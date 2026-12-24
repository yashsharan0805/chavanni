import Cocoa
import Darwin
import ServiceManagement

// MARK: - Data Models

struct DesktopPaths: Decodable {
    let dataDir: String
    let configDir: String
    let backupsDir: String
    let logsDir: String
    let version: String

    enum CodingKeys: String, CodingKey {
        case dataDir = "data_dir"
        case configDir = "config_dir"
        case backupsDir = "backups_dir"
        case logsDir = "logs_dir"
        case version
    }
}

struct StatusEvent: Decodable {
    let event: String
    let url: String?
    let port: Int?
    let pid: Int?
    let message: String?
    let version: String?
}

struct UpdateCheckResult: Decodable {
    let currentVersion: String?
    let latestVersion: String?
    let updateAvailable: Bool?
    let releaseUrl: String?
    let disabled: Bool?
    let error: String?

    enum CodingKeys: String, CodingKey {
        case currentVersion = "current_version"
        case latestVersion = "latest_version"
        case updateAvailable = "update_available"
        case releaseUrl = "release_url"
        case disabled
        case error
    }
}

struct SecondBackupSummary: Decodable {
    let status: String?
    let error: String?
    let destination: String?
}

struct BackupSummary: Decodable {
    let backupPath: String?
    let secondBackup: SecondBackupSummary?

    enum CodingKeys: String, CodingKey {
        case backupPath = "backup_path"
        case secondBackup = "second_backup"
    }
}

struct BackupHelperResult: Decodable {
    let status: String
    let summary: BackupSummary?
    let error: String?
    let backupsDir: String?

    enum CodingKeys: String, CodingKey {
        case status
        case summary
        case error
        case backupsDir = "backups_dir"
    }
}

enum ServerState {
    case starting
    case runningOwned
    case runningExternal
    case stopped
    case failed
}

// MARK: - App Delegate

final class ChavanniAppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private var statusItem: NSStatusItem!
    private var menu: NSMenu!

    private var statusHeaderItem: NSMenuItem!
    private var openItem: NSMenuItem!
    private var restartItem: NSMenuItem!
    private var backupItem: NSMenuItem!
    private var startAtLoginItem: NSMenuItem!
    private var updateAvailableItem: NSMenuItem!
    private var checkUpdatesItem: NSMenuItem!
    private var openDataItem: NSMenuItem!
    private var openLogsItem: NSMenuItem!
    private var quitItem: NSMenuItem!

    private var dataDir: String = ""
    private var configDir: String = ""
    private var backupsDir: String = ""
    private var logsDir: String = ""
    private var appVersion: String = ""

    private var serverPid: pid_t = 0
    private var serverExitSource: DispatchSourceProcess?
    private var serverExitGroup: DispatchGroup?
    private var externalServerPid: pid_t = 0
    private var ownsServer: Bool = false
    private var isStartingServer: Bool = false
    private var startupErrorShown: Bool = false
    private var serverURL: String?
    private var serverState: ServerState = .starting
    private var isQuitting: Bool = false
    private var shutdownComplete: Bool = false
    private var isBackingUp: Bool = false
    private var isCheckingUpdate: Bool = false
    private var pendingReleaseURL: URL?

    private var sigtermSource: DispatchSourceSignal?
    private var sigintSource: DispatchSourceSignal?
    private var updateTimer: Timer?
    private let bgQueue = DispatchQueue(label: "in.chavanni.desktop.bg", qos: .userInitiated, attributes: .concurrent)

    // MARK: - Bundled Python Helpers

    private var pythonPath: String {
        Bundle.main.bundleURL
            .appendingPathComponent("Contents/Resources/Python/bin/python3.12")
            .path
    }

    private func pythonEnvironment() -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        env.removeValue(forKey: "PYTHONPATH")
        env.removeValue(forKey: "PYTHONHOME")
        env.removeValue(forKey: "VIRTUAL_ENV")
        return env
    }

    private func makePythonProcess(arguments: [String]) -> Process {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: pythonPath)
        proc.arguments = ["-I", "-B", "-m", "chavanni"] + arguments
        proc.environment = pythonEnvironment()
        return proc
    }

    private func runPythonSync(arguments: [String], timeoutSeconds: TimeInterval = 30.0) -> (exitCode: Int32, stdout: Data, stderr: Data) {
        let proc = makePythonProcess(arguments: arguments)
        let outPipe = Pipe()
        let errPipe = Pipe()
        proc.standardOutput = outPipe
        proc.standardError = errPipe

        do {
            try proc.run()
        } catch {
            return (-1, Data(), Data(error.localizedDescription.utf8))
        }

        let group = DispatchGroup()
        var outData = Data()
        var errData = Data()

        group.enter()
        bgQueue.async {
            outData = outPipe.fileHandleForReading.readDataToEndOfFile()
            group.leave()
        }
        group.enter()
        bgQueue.async {
            errData = errPipe.fileHandleForReading.readDataToEndOfFile()
            group.leave()
        }

        let deadline = Date().addingTimeInterval(timeoutSeconds)
        while proc.isRunning && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.05)
        }
        if proc.isRunning {
            proc.terminate()
        }
        proc.waitUntilExit()
        _ = group.wait(timeout: .now() + 2.0)

        return (proc.terminationStatus, outData, errData)
    }

    // MARK: - Application Lifecycle

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Single-instance check: if another Chavanni.app is already running, reopen browser and exit.
        if let bundleID = Bundle.main.bundleIdentifier {
            let myPID = ProcessInfo.processInfo.processIdentifier
            let others = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
                .filter { $0.processIdentifier != myPID }
            if !others.isEmpty {
                let res = runPythonSync(arguments: ["start", "--reopen-only"], timeoutSeconds: 15.0)
                if res.exitCode != 0 {
                    let errText = String(data: res.stderr, encoding: .utf8)?
                        .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    showCalmAlert(
                        title: "Could not open Chavanni",
                        message: errText.isEmpty ? "Could not open Chavanni in your browser." : errText,
                        offerOpenLogs: false
                    )
                }
                exit(0)
            }
        }

        let event = NSAppleEventManager.shared().currentAppleEvent
        let launchedAtLogin =
            event?.eventID == kAEOpenApplication &&
            event?.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
        let noBrowser = launchedAtLogin || CommandLine.arguments.contains("--no-browser")

        resolvePaths()
        setupSignalHandlers()
        setupStatusItem()
        startServer(noBrowser: noBrowser)

        // Silent update check at startup (uses 24h cache) and repeating 24h timer.
        bgQueue.asyncAfter(deadline: .now() + 5.0) { [weak self] in
            self?.performUpdateCheck(force: false, userInitiated: false)
        }
        updateTimer = Timer.scheduledTimer(withTimeInterval: 24 * 3600, repeats: true) { [weak self] _ in
            self?.bgQueue.async {
                self?.performUpdateCheck(force: false, userInitiated: false)
            }
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openChavanniAction(nil)
        return false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if shutdownComplete || (!ownsServer && !isStartingServer) || serverPid <= 0 {
            return .terminateNow
        }
        beginGracefulShutdown {
            NSApp.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }

    private func runOnMainRunLoop(_ block: @escaping () -> Void) {
        let rl = CFRunLoopGetMain()
        CFRunLoopPerformBlock(rl, CFRunLoopMode.commonModes.rawValue, block)
        CFRunLoopWakeUp(rl)
    }

    private func setupSignalHandlers() {
        signal(SIGTERM, SIG_IGN)
        let termSrc = DispatchSource.makeSignalSource(signal: SIGTERM, queue: bgQueue)
        termSrc.setEventHandler { [weak self] in
            self?.runOnMainRunLoop {
                NSApp.terminate(nil)
            }
        }
        termSrc.resume()
        sigtermSource = termSrc

        signal(SIGINT, SIG_IGN)
        let intSrc = DispatchSource.makeSignalSource(signal: SIGINT, queue: bgQueue)
        intSrc.setEventHandler { [weak self] in
            self?.runOnMainRunLoop {
                NSApp.terminate(nil)
            }
        }
        intSrc.resume()
        sigintSource = intSrc
    }

    // MARK: - Path Resolution

    private func resolvePaths() {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let fallbackData = (home as NSString).appendingPathComponent(".local/share/chavanni")
        let fallbackConfig = (home as NSString).appendingPathComponent(".config/chavanni")
        let bundleVersion = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "0.0.0"

        dataDir = fallbackData
        configDir = fallbackConfig
        backupsDir = (fallbackData as NSString).appendingPathComponent("backups")
        logsDir = (fallbackData as NSString).appendingPathComponent("logs")
        appVersion = bundleVersion

        let res = runPythonSync(arguments: ["desktop-helper", "paths"], timeoutSeconds: 15.0)
        if res.exitCode == 0, let decoded = try? JSONDecoder().decode(DesktopPaths.self, from: res.stdout) {
            dataDir = decoded.dataDir
            configDir = decoded.configDir
            backupsDir = decoded.backupsDir
            logsDir = decoded.logsDir
            if !decoded.version.isEmpty {
                appVersion = decoded.version
            }
        }
    }

    // MARK: - Menu Bar UI

    private func setupStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = statusItem.button {
            if let image = Bundle.main.image(forResource: "ChavanniTrayTemplate") {
                image.isTemplate = true
                image.size = NSSize(width: 18, height: 18)
                button.image = image
                button.toolTip = "Chavanni"
            } else {
                button.title = "¼"
                button.toolTip = "Chavanni"
            }
        }

        menu = NSMenu()
        menu.delegate = self

        statusHeaderItem = NSMenuItem(title: "Chavanni v\(appVersion) — Starting…", action: nil, keyEquivalent: "")
        statusHeaderItem.isEnabled = false
        menu.addItem(statusHeaderItem)

        openItem = NSMenuItem(title: "Open Chavanni", action: #selector(openChavanniAction(_:)), keyEquivalent: "o")
        openItem.target = self
        menu.addItem(openItem)

        restartItem = NSMenuItem(title: "Start Chavanni", action: #selector(restartChavanniAction(_:)), keyEquivalent: "r")
        restartItem.target = self
        restartItem.isHidden = true
        menu.addItem(restartItem)

        backupItem = NSMenuItem(title: "Back up now", action: #selector(backupNowAction(_:)), keyEquivalent: "b")
        backupItem.target = self
        menu.addItem(backupItem)

        menu.addItem(NSMenuItem.separator())

        startAtLoginItem = NSMenuItem(title: "Start at login", action: #selector(toggleStartAtLoginAction(_:)), keyEquivalent: "")
        startAtLoginItem.target = self
        menu.addItem(startAtLoginItem)

        updateAvailableItem = NSMenuItem(title: "Update available — Download…", action: #selector(openUpdateDownloadAction(_:)), keyEquivalent: "")
        updateAvailableItem.target = self
        updateAvailableItem.isHidden = true
        menu.addItem(updateAvailableItem)

        checkUpdatesItem = NSMenuItem(title: "Check for updates…", action: #selector(checkUpdatesAction(_:)), keyEquivalent: "")
        checkUpdatesItem.target = self
        menu.addItem(checkUpdatesItem)

        openDataItem = NSMenuItem(title: "Open Data Folder…", action: #selector(openDataFolderAction(_:)), keyEquivalent: "")
        openDataItem.target = self
        menu.addItem(openDataItem)

        openLogsItem = NSMenuItem(title: "Open Logs Folder…", action: #selector(openLogsFolderAction(_:)), keyEquivalent: "")
        openLogsItem.target = self
        menu.addItem(openLogsItem)

        menu.addItem(NSMenuItem.separator())

        quitItem = NSMenuItem(title: "Quit Chavanni", action: #selector(quitAction(_:)), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
        refreshLoginItemState()
    }

    func menuWillOpen(_ menu: NSMenu) {
        refreshLoginItemState()
    }

    private func refreshLoginItemState() {
        let status = SMAppService.mainApp.status
        startAtLoginItem.state = (status == .enabled) ? .on : .off
    }

    private func updateMenuForState() {
        switch serverState {
        case .starting:
            statusHeaderItem.title = "Chavanni v\(appVersion) — Starting…"
            restartItem.isHidden = true
            quitItem.title = "Quit Chavanni"
        case .runningOwned:
            statusHeaderItem.title = "Chavanni v\(appVersion) — Running"
            restartItem.isHidden = true
            quitItem.title = "Quit Chavanni"
        case .runningExternal:
            statusHeaderItem.title = "Chavanni v\(appVersion) — Running (started externally)"
            restartItem.isHidden = true
            quitItem.title = "Quit Menu Bar Launcher"
        case .stopped:
            statusHeaderItem.title = "Chavanni — Stopped"
            restartItem.isHidden = false
            quitItem.title = "Quit Menu Bar Launcher"
        case .failed:
            statusHeaderItem.title = "Chavanni — Could not start"
            restartItem.isHidden = false
            quitItem.title = "Quit Menu Bar Launcher"
        }
    }

    // MARK: - Server Lifecycle & --status-fd (posix_spawn)

    private func ensureFdAbove(_ fd: Int32, minFd: Int32) -> Int32 {
        if fd >= minFd {
            _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
            return fd
        }
        let duped = fcntl(fd, F_DUPFD_CLOEXEC, minFd)
        if duped >= 0 {
            close(fd)
            return duped
        }
        _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
        return fd
    }

    private func startServer(noBrowser: Bool) {
        guard serverPid <= 0 else { return }

        serverState = .starting
        ownsServer = false
        isStartingServer = true
        startupErrorShown = false
        externalServerPid = 0
        updateMenuForState()

        // Ensure logs directory exists before passing --log-file.
        try? FileManager.default.createDirectory(
            atPath: logsDir,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        let logFilePath = (logsDir as NSString).appendingPathComponent("desktop.log")

        var statusFds: [Int32] = [-1, -1]
        guard pipe(&statusFds) == 0 else {
            isStartingServer = false
            handleStartupError("Could not create status pipe (errno \(errno)).")
            return
        }
        var stderrFds: [Int32] = [-1, -1]
        guard pipe(&stderrFds) == 0 else {
            close(statusFds[0])
            close(statusFds[1])
            isStartingServer = false
            handleStartupError("Could not create stderr pipe (errno \(errno)).")
            return
        }

        // Move write ends to fds >= 4 so dup2(..., 2) and dup2(..., 3) always clear FD_CLOEXEC
        // on the child target fds while POSIX_SPAWN_CLOEXEC_DEFAULT closes all other fds.
        let statusReadFD = ensureFdAbove(statusFds[0], minFd: 4)
        let statusWriteFD = ensureFdAbove(statusFds[1], minFd: 4)
        let stderrReadFD = ensureFdAbove(stderrFds[0], minFd: 4)
        let stderrWriteFD = ensureFdAbove(stderrFds[1], minFd: 4)

        var fileActions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&fileActions)
        defer { posix_spawn_file_actions_destroy(&fileActions) }
        posix_spawn_file_actions_addopen(&fileActions, STDIN_FILENO, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_addopen(&fileActions, STDOUT_FILENO, "/dev/null", O_WRONLY, 0)
        posix_spawn_file_actions_adddup2(&fileActions, stderrWriteFD, STDERR_FILENO)
        posix_spawn_file_actions_adddup2(&fileActions, statusWriteFD, 3)

        var attr: posix_spawnattr_t?
        posix_spawnattr_init(&attr)
        defer { posix_spawnattr_destroy(&attr) }
        posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_CLOEXEC_DEFAULT))

        var argvStrings = [
            pythonPath,
            "-I",
            "-B",
            "-m",
            "chavanni",
            "start",
            "--log-file",
            logFilePath,
            "--status-fd",
            "3",
        ]
        if noBrowser {
            argvStrings.append("--no-browser")
        }
        let cArgv: [UnsafeMutablePointer<CChar>?] = argvStrings.map { strdup($0) } + [nil]
        defer { cArgv.forEach { if let p = $0 { free(p) } } }

        let envStrings = pythonEnvironment().map { "\($0.key)=\($0.value)" }
        let cEnvp: [UnsafeMutablePointer<CChar>?] = envStrings.map { strdup($0) } + [nil]
        defer { cEnvp.forEach { if let p = $0 { free(p) } } }

        var childPid: pid_t = 0
        let spawnRc = posix_spawn(&childPid, pythonPath, &fileActions, &attr, cArgv, cEnvp)

        // Always close child write ends in parent immediately.
        close(statusWriteFD)
        close(stderrWriteFD)

        guard spawnRc == 0, childPid > 0 else {
            close(statusReadFD)
            close(stderrReadFD)
            isStartingServer = false
            let errStr = String(cString: strerror(spawnRc))
            handleStartupError("Could not launch Chavanni Python runtime: \(errStr)")
            return
        }

        // Track the spawned server immediately so Quit during startup never orphans it.
        serverPid = childPid
        let exitGroup = DispatchGroup()
        exitGroup.enter()
        serverExitGroup = exitGroup

        let ioGroup = DispatchGroup()
        let stderrLock = NSLock()
        var capturedStderr = Data()

        ioGroup.enter()
        bgQueue.async { [weak self] in
            self?.readStatusPipe(fd: statusReadFD)
            ioGroup.leave()
        }

        ioGroup.enter()
        bgQueue.async {
            defer {
                close(stderrReadFD)
                ioGroup.leave()
            }
            var chunk = [UInt8](repeating: 0, count: 4096)
            let maxBytes = 65536
            while true {
                let n = read(stderrReadFD, &chunk, chunk.count)
                if n > 0 {
                    stderrLock.lock()
                    let remaining = maxBytes - capturedStderr.count
                    if remaining > 0 {
                        capturedStderr.append(chunk, count: min(n, remaining))
                    }
                    stderrLock.unlock()
                } else if n == 0 {
                    break
                } else if errno != EINTR {
                    break
                }
            }
        }

        let procSource = DispatchSource.makeProcessSource(
            identifier: childPid,
            eventMask: .exit,
            queue: bgQueue
        )
        procSource.setEventHandler { [weak self] in
            procSource.cancel()
            var waitStatus: Int32 = 0
            while waitpid(childPid, &waitStatus, 0) < 0 && errno == EINTR {}
            // Allow status/stderr readers to drain final bytes before handling exit.
            _ = ioGroup.wait(timeout: .now() + 0.5)
            exitGroup.leave()

            stderrLock.lock()
            let errText = String(data: capturedStderr, encoding: .utf8)?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            stderrLock.unlock()

            DispatchQueue.main.async {
                guard let self else { return }
                if self.serverPid == childPid {
                    self.serverPid = 0
                    self.serverExitSource = nil
                    self.serverExitGroup = nil
                }
                let wasOwned = self.ownsServer
                let wasStarting = self.isStartingServer
                let hadShownError = self.startupErrorShown
                self.ownsServer = false
                self.isStartingServer = false

                if self.isQuitting {
                    return
                }
                if wasStarting && !hadShownError {
                    let msg = errText.isEmpty
                        ? "Chavanni exited unexpectedly during startup. Check the logs folder for details."
                        : errText
                    self.handleStartupError(msg)
                } else if wasOwned {
                    self.serverState = .stopped
                    self.updateMenuForState()
                }
            }
        }
        serverExitSource = procSource
        procSource.resume()
    }

    private func readStatusPipe(fd: Int32) {
        defer { close(fd) }
        var buffer = Data()
        var chunk = [UInt8](repeating: 0, count: 4096)

        while true {
            let n = read(fd, &chunk, chunk.count)
            if n > 0 {
                buffer.append(chunk, count: n)
                while let newlineIndex = buffer.firstIndex(of: 0x0A) {
                    let lineData = buffer.subdata(in: buffer.startIndex..<newlineIndex)
                    buffer.removeSubrange(buffer.startIndex...newlineIndex)
                    if !lineData.isEmpty {
                        handleStatusLine(lineData)
                    }
                }
            } else if n == 0 {
                if !buffer.isEmpty {
                    handleStatusLine(buffer)
                }
                break
            } else {
                if errno == EINTR {
                    continue
                }
                break
            }
        }
    }

    private func handleStatusLine(_ lineData: Data) {
        guard let evt = try? JSONDecoder().decode(StatusEvent.self, from: lineData) else {
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            switch evt.event {
            case "starting":
                if let ver = evt.version, !ver.isEmpty {
                    self.appVersion = ver
                }
                self.serverState = .starting
                self.updateMenuForState()
            case "ready":
                self.ownsServer = true
                self.isStartingServer = false
                self.externalServerPid = 0
                self.serverURL = evt.url
                self.serverState = .runningOwned
                self.updateMenuForState()
            case "reopened":
                self.ownsServer = false
                self.isStartingServer = false
                self.externalServerPid = pid_t(evt.pid ?? 0)
                self.serverURL = evt.url
                self.serverState = .runningExternal
                self.updateMenuForState()
            case "browser_error":
                let msg = evt.message ?? "Could not open your browser automatically."
                self.showCalmAlert(title: "Could not open browser", message: msg, offerOpenLogs: true)
            case "error":
                self.ownsServer = false
                self.isStartingServer = false
                let msg = evt.message ?? "Chavanni could not start."
                self.handleStartupError(msg)
            default:
                break
            }
        }
    }

    private func handleStartupError(_ message: String) {
        startupErrorShown = true
        serverState = .failed
        updateMenuForState()

        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Chavanni could not start"
        alert.informativeText = message
        alert.addButton(withTitle: "Retry")
        alert.addButton(withTitle: "Open Logs")
        alert.addButton(withTitle: "OK")
        let response = alert.runModal()
        if response == .alertFirstButtonReturn {
            startServer(noBrowser: false)
        } else if response == .alertSecondButtonReturn {
            openFolder(logsDir)
        }
    }

    private func isProcessAlive(_ pid: pid_t) -> Bool {
        guard pid > 0 else { return false }
        if kill(pid, 0) == 0 {
            return true
        }
        return errno == EPERM
    }

    // MARK: - Menu Actions

    @objc private func openChavanniAction(_ sender: Any?) {
        if serverState == .stopped || serverState == .failed {
            startServer(noBrowser: false)
            return
        }
        if serverState == .starting {
            return
        }
        if serverState == .runningExternal && !isProcessAlive(externalServerPid) {
            externalServerPid = 0
            startServer(noBrowser: false)
            return
        }
        bgQueue.async { [weak self] in
            guard let self else { return }
            let res = self.runPythonSync(arguments: ["start", "--reopen-only"], timeoutSeconds: 15.0)
            if res.exitCode != 0 {
                let errText = String(data: res.stderr, encoding: .utf8)?
                    .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                DispatchQueue.main.async {
                    let notRunning = errText.localizedCaseInsensitiveContains("not running")
                    let noOwnedAlive = !self.ownsServer || !self.isProcessAlive(self.serverPid)
                    if notRunning || (noOwnedAlive && !self.isProcessAlive(self.externalServerPid)) {
                        self.externalServerPid = 0
                        self.startServer(noBrowser: false)
                        return
                    }
                    let msg = !errText.isEmpty ? errText : "Could not open Chavanni in your browser."
                    self.showCalmAlert(title: "Could not open Chavanni", message: msg, offerOpenLogs: true)
                }
            }
        }
    }

    @objc private func restartChavanniAction(_ sender: Any?) {
        guard serverState == .stopped || serverState == .failed else { return }
        startServer(noBrowser: false)
    }

    @objc private func backupNowAction(_ sender: Any?) {
        guard !isBackingUp else { return }
        isBackingUp = true
        backupItem.isEnabled = false
        backupItem.title = "Backing up…"

        bgQueue.async { [weak self] in
            guard let self else { return }
            let res = self.runPythonSync(arguments: ["desktop-helper", "backup"], timeoutSeconds: 120.0)
            let parsed = try? JSONDecoder().decode(BackupHelperResult.self, from: res.stdout)

            DispatchQueue.main.async {
                self.isBackingUp = false
                self.backupItem.isEnabled = true
                self.backupItem.title = "Back up now"

                if res.exitCode == 0, parsed?.status == "skipped" {
                    let skipMsg = parsed?.error
                        ?? "Leave Sample data mode in Chavanni before backing up your real portfolio."
                    self.showCalmAlert(title: "Backup skipped", message: skipMsg, offerOpenLogs: false)
                    return
                }

                if res.exitCode != 0 || parsed == nil || parsed?.status == "failed" {
                    let errMsg = parsed?.error
                        ?? String(data: res.stderr, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
                        ?? "Backup failed. Check the logs folder for details."
                    self.showCalmAlert(title: "Backup failed", message: errMsg, offerOpenLogs: true)
                    return
                }

                let second = parsed?.summary?.secondBackup
                if let secondStatus = second?.status, secondStatus == "failed" || secondStatus == "error" {
                    let secondErr = second?.error ?? "The second backup folder could not be written."
                    self.showCalmAlert(
                        title: "Backup saved locally (second folder warning)",
                        message: "Your local backup succeeded in \(self.backupsDir), but copying to your second backup folder reported: \(secondErr)",
                        offerOpenLogs: false
                    )
                } else {
                    let pathInfo = parsed?.summary?.backupPath ?? self.backupsDir
                    self.showCalmAlert(
                        title: "Backup complete",
                        message: "A verified backup was saved to:\n\(pathInfo)",
                        offerOpenLogs: false
                    )
                }
            }
        }
    }

    @objc private func toggleStartAtLoginAction(_ sender: Any?) {
        let service = SMAppService.mainApp
        do {
            if service.status == .enabled {
                try service.unregister()
            } else {
                try service.register()
            }
        } catch {
            // Check if macOS requires explicit user approval in System Settings.
            if service.status == .requiresApproval {
                showLoginApprovalAlert()
            } else {
                showCalmAlert(
                    title: "Could not update Start at login",
                    message: error.localizedDescription,
                    offerOpenLogs: false
                )
            }
            refreshLoginItemState()
            return
        }

        if service.status == .requiresApproval {
            showLoginApprovalAlert()
        }
        refreshLoginItemState()
    }

    private func showLoginApprovalAlert() {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.alertStyle = .informational
        alert.messageText = "Approve Chavanni in Login Items"
        alert.informativeText = "macOS requires your approval in System Settings → General → Login Items to start Chavanni at login."
        alert.addButton(withTitle: "Open Login Items")
        alert.addButton(withTitle: "Later")
        if alert.runModal() == .alertFirstButtonReturn {
            SMAppService.openSystemSettingsLoginItems()
        }
    }

    @objc private func checkUpdatesAction(_ sender: Any?) {
        guard !isCheckingUpdate else { return }
        isCheckingUpdate = true
        checkUpdatesItem.isEnabled = false
        checkUpdatesItem.title = "Checking for updates…"

        bgQueue.async { [weak self] in
            self?.performUpdateCheck(force: true, userInitiated: true)
        }
    }

    private func performUpdateCheck(force: Bool, userInitiated: Bool) {
        var args = ["desktop-helper", "check-update"]
        if force {
            args.append("--force")
        }
        let res = runPythonSync(arguments: args, timeoutSeconds: 20.0)
        let parsed = try? JSONDecoder().decode(UpdateCheckResult.self, from: res.stdout)

        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.isCheckingUpdate = false
            self.checkUpdatesItem.isEnabled = true
            self.checkUpdatesItem.title = "Check for updates…"

            guard let result = parsed else {
                if userInitiated {
                    self.showCalmAlert(
                        title: "Could not check for updates",
                        message: "Unable to reach GitHub releases right now. Try again later.",
                        offerOpenLogs: false
                    )
                }
                return
            }

            if result.updateAvailable == true,
               let latest = result.latestVersion,
               let urlStr = result.releaseUrl,
               let url = Self.validatedReleaseURL(urlStr) {
                self.pendingReleaseURL = url
                self.updateAvailableItem.title = "Update available (v\(latest)) — Download…"
                self.updateAvailableItem.isHidden = false
                if userInitiated {
                    NSApp.activate(ignoringOtherApps: true)
                    let alert = NSAlert()
                    alert.alertStyle = .informational
                    alert.messageText = "Chavanni v\(latest) is available"
                    alert.informativeText = "You are running v\(self.appVersion). Download the latest release from GitHub."
                    alert.addButton(withTitle: "Download…")
                    alert.addButton(withTitle: "Later")
                    if alert.runModal() == .alertFirstButtonReturn {
                        NSWorkspace.shared.open(url)
                    }
                }
            } else {
                self.pendingReleaseURL = nil
                self.updateAvailableItem.isHidden = true
                if userInitiated {
                    if result.disabled == true {
                        let disabledMsg = (result.error?.isEmpty == false)
                            ? result.error!
                            : "CHAVANNI_NO_UPDATE_CHECK is enabled in your environment."
                        self.showCalmAlert(
                            title: "Update checks are disabled",
                            message: disabledMsg,
                            offerOpenLogs: false
                        )
                    } else if let err = result.error, !err.isEmpty {
                        self.showCalmAlert(
                            title: "Could not check for updates",
                            message: err,
                            offerOpenLogs: false
                        )
                    } else {
                        self.showCalmAlert(
                            title: "You are up to date",
                            message: "Chavanni v\(self.appVersion) is the latest release.",
                            offerOpenLogs: false
                        )
                    }
                }
            }
        }
    }

    private static func validatedReleaseURL(_ raw: String) -> URL? {
        guard let url = URL(string: raw),
              url.scheme == "https",
              url.host == "github.com",
              url.path.hasPrefix("/shantanugoel/chavanni/releases/tag/v") else {
            return nil
        }
        return url
    }

    @objc private func openUpdateDownloadAction(_ sender: Any?) {
        if let url = pendingReleaseURL {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func openDataFolderAction(_ sender: Any?) {
        openFolder(dataDir)
    }

    @objc private func openLogsFolderAction(_ sender: Any?) {
        openFolder(logsDir)
    }

    private func openFolder(_ path: String) {
        try? FileManager.default.createDirectory(
            atPath: path,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        NSWorkspace.shared.open(URL(fileURLWithPath: path))
    }

    @objc private func quitAction(_ sender: Any?) {
        NSApp.terminate(nil)
    }

    private func beginGracefulShutdown(completion: @escaping () -> Void) {
        guard !isQuitting else { return }
        isQuitting = true
        updateTimer?.invalidate()
        updateTimer = nil

        statusHeaderItem.title = "Chavanni — Stopping…"
        openItem.isEnabled = false
        restartItem.isEnabled = false
        backupItem.isEnabled = false
        quitItem.isEnabled = false

        guard (ownsServer || isStartingServer), serverPid > 0 else {
            shutdownComplete = true
            completion()
            return
        }

        let pid = serverPid
        let exitGroup = serverExitGroup
        bgQueue.async { [weak self] in
            // Graceful SIGTERM so uvicorn flushes WAL, removes runtime.json, and releases lock.
            kill(pid, SIGTERM)
            if let group = exitGroup {
                if group.wait(timeout: .now() + 20.0) == .timedOut {
                    kill(pid, SIGKILL)
                    _ = group.wait(timeout: .now() + 2.0)
                }
            } else {
                let deadline = Date().addingTimeInterval(20.0)
                while kill(pid, 0) == 0 && Date() < deadline {
                    Thread.sleep(forTimeInterval: 0.1)
                }
                if kill(pid, 0) == 0 {
                    kill(pid, SIGKILL)
                }
            }
            self?.runOnMainRunLoop {
                self?.shutdownComplete = true
                completion()
            }
        }
    }

    // MARK: - Alerts

    private func showCalmAlert(title: String, message: String, offerOpenLogs: Bool) {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.alertStyle = .informational
        alert.messageText = title
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        if offerOpenLogs {
            alert.addButton(withTitle: "Open Logs")
        }
        let response = alert.runModal()
        if offerOpenLogs && response == .alertSecondButtonReturn {
            openFolder(logsDir)
        }
    }
}

// MARK: - Main Entrypoint

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = ChavanniAppDelegate()
app.delegate = delegate
app.run()

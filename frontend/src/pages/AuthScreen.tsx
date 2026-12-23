import {
  Check,
  Copy,
  Database,
  FileSpreadsheet,
  KeyRound,
  Lock,
  Monitor,
  Moon,
  ShieldCheck,
  Sun,
} from "lucide-react";
import React, { useEffect, useState } from "react";
import { BrandMark } from "../components/common/BrandMark";
import type { ThemeMode } from "../components/shell/AppShell";

export interface AuthScreenProps {
  hasPasskeys: boolean;
  rpId: string;
  scope?: string | null;
  dataMode?: "real" | "sample";
  launchMode?: "start" | "web";
  hasLegacyPasskeys?: boolean;
  themeMode?: ThemeMode;
  onCycleTheme?: () => void;
  onAuthenticated: () => void;
  webauthnError?: string | null;
}

async function readErrorDetail(res: Response, fallback: string): Promise<string> {
  try {
    const body = await res.json();
    if (body && typeof body.detail === "string" && body.detail) return body.detail;
  } catch {
    // Non-JSON response (e.g. proxy 502 HTML)
  }
  return `${fallback} (${res.status})`;
}

function bufferToBase64url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let str = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    str += String.fromCharCode(bytes[i]);
  }
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64urlToBuffer(b64u: string): ArrayBuffer {
  const pad = b64u.length % 4 === 0 ? "" : "=".repeat(4 - (b64u.length % 4));
  const b64 = b64u.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  hasPasskeys,
  rpId,
  scope,
  dataMode = "real",
  launchMode = "web",
  hasLegacyPasskeys = false,
  themeMode = "system",
  onCycleTheme,
  onAuthenticated,
  webauthnError = null,
}) => {
  const [mode, setMode] = useState<"passkey" | "recovery" | "bootstrap">(
    scope === "passkey_recovery_only" || !hasPasskeys ? "bootstrap" : "passkey"
  );
  const [recoveryVerified, setRecoveryVerified] = useState(false);
  useEffect(() => {
    if (scope === "passkey_recovery_only") {
      setMode("bootstrap");
    }
  }, [scope]);

  const [bootstrapToken, setBootstrapToken] = useState("");
  const [cliTab, setCliTab] = useState<"local" | "docker">("local");
  const [copiedCli, setCopiedCli] = useState(false);
  const [copiedStartCmd, setCopiedStartCmd] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState("");
  const [issuedRecoveryKey, setIssuedRecoveryKey] = useState<string | null>(null);
  const [copiedRecovery, setCopiedRecovery] = useState(false);
  const [recoveryConfirmed, setRecoveryConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isRecoverySetup = scope === "passkey_recovery_only" || recoveryVerified;
  const startCommand = "chavanni start";
  const cliCommand =
    cliTab === "local"
      ? "uv run chavanni auth bootstrap"
      : "docker compose exec web chavanni auth bootstrap";

  const copyText = async (text: string, onDone: () => void) => {
    try {
      await navigator.clipboard.writeText(text);
      onDone();
    } catch {
      // ignore clipboard errors on non-HTTPS contexts
    }
  };

  const handlePasskeyLogin = async () => {
    if (webauthnError) return;
    setBusy(true);
    setError(null);
    try {
      const optRes = await fetch("/api/auth/login/options", { method: "POST" });
      if (!optRes.ok)
        throw new Error(await readErrorDetail(optRes, "Failed to get passkey options"));
      const { challenge_id, options } = await optRes.json();

      const publicKey: PublicKeyCredentialRequestOptions = {
        ...options,
        challenge: base64urlToBuffer(options.challenge),
        allowCredentials: (options.allowCredentials || []).map(
          (c: { id: string; type: PublicKeyCredentialType }) => ({
            ...c,
            id: base64urlToBuffer(c.id),
          })
        ),
      };
      const cred = (await navigator.credentials.get({ publicKey })) as PublicKeyCredential | null;
      if (!cred) throw new Error("Passkey prompt cancelled.");
      const resp = cred.response as AuthenticatorAssertionResponse;

      const verRes = await fetch("/api/auth/login/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          challenge_id,
          credential: {
            id: cred.id,
            rawId: bufferToBase64url(cred.rawId),
            type: cred.type,
            response: {
              authenticatorData: bufferToBase64url(resp.authenticatorData),
              clientDataJSON: bufferToBase64url(resp.clientDataJSON),
              signature: bufferToBase64url(resp.signature),
              userHandle: resp.userHandle ? bufferToBase64url(resp.userHandle) : null,
            },
          },
        }),
      });
      if (!verRes.ok) throw new Error(await readErrorDetail(verRes, "Passkey verification failed"));
      onAuthenticated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Authentication failed");
    } finally {
      setBusy(false);
    }
  };

  const handleRegisterPasskey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (webauthnError) return;
    setBusy(true);
    setError(null);
    try {
      const optRes = await fetch("/api/auth/register/options", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bootstrap_token: bootstrapToken || null, label: "Primary Passkey" }),
      });
      if (!optRes.ok) throw new Error(await readErrorDetail(optRes, "Bootstrap token rejected"));
      const { challenge_id, options } = await optRes.json();

      const publicKey: PublicKeyCredentialCreationOptions = {
        ...options,
        challenge: base64urlToBuffer(options.challenge),
        user: {
          ...options.user,
          id: base64urlToBuffer(options.user.id),
        },
        excludeCredentials: (options.excludeCredentials || []).map(
          (c: { id: string; type: PublicKeyCredentialType }) => ({
            ...c,
            id: base64urlToBuffer(c.id),
          })
        ),
      };
      const cred = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential | null;
      if (!cred) throw new Error("Passkey registration cancelled.");
      const resp = cred.response as AuthenticatorAttestationResponse;

      const verRes = await fetch("/api/auth/register/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          challenge_id,
          bootstrap_token: bootstrapToken || null,
          label: "Primary Passkey",
          credential: {
            id: cred.id,
            rawId: bufferToBase64url(cred.rawId),
            type: cred.type,
            response: {
              attestationObject: bufferToBase64url(resp.attestationObject),
              clientDataJSON: bufferToBase64url(resp.clientDataJSON),
              transports: resp.getTransports ? resp.getTransports() : [],
            },
          },
        }),
      });
      if (!verRes.ok)
        throw new Error(await readErrorDetail(verRes, "Registration verification failed"));
      const data = await verRes.json();
      if (data.recovery_key) {
        setIssuedRecoveryKey(data.recovery_key);
      } else {
        onAuthenticated();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Passkey registration failed");
    } finally {
      setBusy(false);
    }
  };

  const handleRecoveryLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/recovery/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recovery_key: recoveryKey }),
      });
      if (!res.ok) throw new Error(await readErrorDetail(res, "Invalid recovery key"));
      setRecoveryVerified(true);
      setMode("bootstrap");
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Recovery failed");
    } finally {
      setBusy(false);
    }
  };

  const ThemeIcon = themeMode === "light" ? Sun : themeMode === "dark" ? Moon : Monitor;

  return (
    <div className="min-h-screen grid grid-cols-1 lg:grid-cols-[1.05fr_1fr] bg-[var(--cv-surface)] text-[var(--cv-ink)]">
      {/* Left Brand Showcase Vault */}
      <section className="relative overflow-hidden bg-[#17223f] text-[#f4ecdc] p-8 sm:p-12 lg:p-16 flex flex-col justify-between">
        {/* Subtle guilloche radial coin motif */}
        <svg
          aria-hidden="true"
          viewBox="0 0 600 600"
          className="pointer-events-none absolute -right-28 -bottom-28 w-[520px] h-[520px] opacity-[0.09]"
        >
          <circle cx="300" cy="300" r="270" stroke="#c08a2a" strokeWidth="1.5" fill="none" />
          <circle
            cx="300"
            cy="300"
            r="230"
            stroke="#c08a2a"
            strokeWidth="1"
            strokeDasharray="6 6"
            fill="none"
          />
          <circle cx="300" cy="300" r="190" stroke="#f4ecdc" strokeWidth="1" fill="none" />
          <circle
            cx="300"
            cy="300"
            r="145"
            stroke="#c08a2a"
            strokeWidth="1.2"
            strokeDasharray="3 5"
            fill="none"
          />
          <circle cx="300" cy="300" r="100" stroke="#f4ecdc" strokeWidth="1" fill="none" />
        </svg>

        <div className="relative z-10 flex items-center gap-3">
          <BrandMark size={38} />
          <div>
            <div className="text-[18px] font-semibold tracking-tight text-white">Chavanni</div>
            <div className="text-[10px] uppercase tracking-[0.14em] text-[#c3bca8]">
              Indian Family Wealth Ledger
            </div>
          </div>
        </div>

        <div className="relative z-10 my-10 lg:my-0 max-w-md space-y-6">
          <h1 className="font-serif-display text-[30px] sm:text-[36px] leading-[1.18] text-white">
            Your family&apos;s money, accounted on your own ledger.
          </h1>
          <p className="text-[14px] leading-relaxed text-[#cfc7b4]">
            Mutual funds, stocks, ETFs, SGBs, EPF and PPF across every family PAN. Stored on your
            computer, with tax worksheets you can check.
          </p>

          <ul className="space-y-3 pt-2 text-[13px] text-[#e6dfcf]">
            <li className="flex items-start gap-2.5">
              <Database className="w-4 h-4 text-[#dfa74b] shrink-0 mt-0.5" />
              <span>
                <strong className="font-semibold text-white">Private ledger:</strong>{" "}
                every transaction is kept in a dated history you can review, edit or reverse, with
                exact statement reconciliation.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <FileSpreadsheet className="w-4 h-4 text-[#dfa74b] shrink-0 mt-0.5" />
              <span>
                <strong className="font-semibold text-white">Multi-PAN tax:</strong>{" "}
                Schedule 112A, grandfathering, harvesting and dividends across years.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <Lock className="w-4 h-4 text-[#dfa74b] shrink-0 mt-0.5" />
              <span>
                <strong className="font-semibold text-white">Local-first:</strong>{" "}
                bulk AMFI/NSE feeds, no paid APIs, read-only MCP for AI tools.
              </span>
            </li>
          </ul>
        </div>

        <div className="relative z-10 text-[12px] text-[#a7a08f]">
          Self-hosted · No telemetry ·{" "}
          {launchMode === "start" && !hasPasskeys
            ? "Local-first & private"
            : "Passkey protected"}
        </div>
      </section>

      {/* Right Authentication Card */}
      <section className="relative flex flex-col items-center justify-center gap-4 px-6 pb-6 pt-6 sm:p-10">
        {onCycleTheme && (
          <button
            type="button"
            onClick={onCycleTheme}
            title={`Theme: ${themeMode}`}
            aria-label={`Switch theme, currently ${themeMode}`}
            className="self-end sm:absolute sm:top-5 sm:right-5 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface-raised)] text-[12px] text-[var(--cv-ink-muted)] hover:text-[var(--cv-ink)]"
          >
            <ThemeIcon className="w-3.5 h-3.5" />
            <span className="capitalize">{themeMode}</span>
          </button>
        )}

        <div className="w-full max-w-md cv-card p-6 sm:p-8 space-y-5">
          {dataMode === "sample" && (
            <div
              role="status"
              className="p-3 rounded-[2px] border border-[var(--cv-gold)]/60 bg-[var(--cv-gold-soft)] text-[12.5px] leading-relaxed"
            >
              <strong>Sample data is active.</strong> Sign in to explore the made-up sample
              portfolio or leave sample data from the banner inside the app.
            </div>
          )}
          {webauthnError && (
            <div
              role="alert"
              className="p-3.5 rounded-[2px] border border-[var(--cv-error)] bg-[var(--cv-error-soft)] text-[var(--cv-error)] text-[12.5px] leading-relaxed font-medium"
            >
              {webauthnError}
            </div>
          )}
          {issuedRecoveryKey ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-[var(--cv-gain)] font-semibold text-[14px]">
                <ShieldCheck className="w-5 h-5 shrink-0" />
                <span>Passkey registered. Save your recovery key.</span>
              </div>
              <p className="text-[13px] text-[var(--cv-ink-muted)] leading-relaxed">
                This recovery key is shown once and stored only as a one-way hash. Keep it in your
                password manager to regain access if you lose your device.
              </p>

              <div className="space-y-2">
                <div className="font-mono-code text-[15px] p-3.5 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface-sunken)] text-center tracking-wider select-all break-all">
                  {issuedRecoveryKey}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    copyText(issuedRecoveryKey, () => {
                      setCopiedRecovery(true);
                      setTimeout(() => setCopiedRecovery(false), 1800);
                    })
                  }
                  className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[12px] font-semibold hover:border-[var(--cv-accent)]"
                >
                  {copiedRecovery ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[var(--cv-gain)]" />
                      <span>Copied recovery key</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy recovery key</span>
                    </>
                  )}
                </button>
              </div>

              <label className="flex items-start gap-2.5 p-2.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[12px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={recoveryConfirmed}
                  onChange={(e) => setRecoveryConfirmed(e.target.checked)}
                  className="mt-0.5"
                />
                <span>I have saved this recovery key in a safe place.</span>
              </label>

              <button
                type="button"
                disabled={!recoveryConfirmed}
                onClick={onAuthenticated}
                className="w-full py-2.5 px-4 rounded-[2px] bg-[var(--cv-accent)] hover:bg-[var(--cv-accent-hover)] text-[var(--cv-accent-ink)] font-semibold text-[13px] disabled:opacity-45 transition-colors"
              >
                Continue to Ledger Workbench
              </button>
            </div>
          ) : launchMode === "start" && !isRecoverySetup && !(mode === "recovery" && hasPasskeys && !webauthnError) ? (
            hasPasskeys && !webauthnError ? (
              <div className="space-y-5">
                <div>
                  <h2 className="text-[20px] font-semibold tracking-tight">Unlock your ledger</h2>
                  <p className="text-[13px] text-[var(--cv-ink-muted)] mt-1">
                    Sign in with your hardware key, Touch ID, or browser passkey.
                  </p>
                </div>

                <button
                  type="button"
                  disabled={busy}
                  onClick={handlePasskeyLogin}
                  className="w-full py-2.5 px-4 rounded-[2px] bg-[var(--cv-accent)] hover:bg-[var(--cv-accent-hover)] text-[var(--cv-accent-ink)] font-semibold text-[14px] flex items-center justify-center gap-2 disabled:opacity-60 transition-colors"
                >
                  <KeyRound className="w-4 h-4" />
                  <span>{busy ? "Waiting for passkey…" : "Sign in with Passkey"}</span>
                </button>

                <div className="flex items-center justify-between text-[12px]">
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setMode("recovery");
                    }}
                    className="text-[var(--cv-accent)] font-semibold hover:underline"
                  >
                    Use 128-bit recovery key
                  </button>
                  {rpId && (
                    <span className="font-mono-code text-[11px] text-[var(--cv-ink-muted)]">
                      RP: {rpId}
                    </span>
                  )}
                </div>

                <div className="pt-4 border-t border-[var(--cv-rule)] space-y-2">
                  <p className="text-[12px] text-[var(--cv-ink-muted)]">
                    Or reopen Chavanni to sign in automatically
                  </p>
                  <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface-sunken)]">
                    <code className="font-mono-code text-[12px] text-[var(--cv-ink)] truncate">
                      {startCommand}
                    </code>
                    <button
                      type="button"
                      aria-label="Copy chavanni start command"
                      onClick={() =>
                        copyText(startCommand, () => {
                          setCopiedStartCmd(true);
                          setTimeout(() => setCopiedStartCmd(false), 1600);
                        })
                      }
                      className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface-raised)] text-[11px] font-semibold hover:border-[var(--cv-accent)]"
                    >
                      {copiedStartCmd ? (
                        <Check className="w-3 h-3 text-[var(--cv-gain)]" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      <span>{copiedStartCmd ? "Copied" : "Copy"}</span>
                    </button>
                  </div>
                  <p className="text-[11px] text-[var(--cv-ink-muted)]">
                    (or{" "}
                    <code className="font-mono-code text-[var(--cv-ink)]">
                      uv run chavanni start
                    </code>{" "}
                    for source installs)
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div>
                  <h2 className="text-[20px] font-semibold tracking-tight">Sign in to Chavanni</h2>
                  <p className="text-[13px] text-[var(--cv-ink-muted)] mt-1 leading-relaxed">
                    Run <code className="font-mono-code text-[var(--cv-ink)]">chavanni start</code>{" "}
                    in your terminal (or{" "}
                    <code className="font-mono-code text-[var(--cv-ink)]">
                      uv run chavanni start
                    </code>{" "}
                    for source installs) to sign in automatically — no token or passkey is needed.
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface-sunken)]">
                  <code className="font-mono-code text-[12px] text-[var(--cv-ink)] truncate">
                    {startCommand}
                  </code>
                  <button
                    type="button"
                    aria-label="Copy chavanni start command"
                    onClick={() =>
                      copyText(startCommand, () => {
                        setCopiedStartCmd(true);
                        setTimeout(() => setCopiedStartCmd(false), 1600);
                      })
                    }
                    className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface-raised)] text-[11px] font-semibold hover:border-[var(--cv-accent)]"
                  >
                    {copiedStartCmd ? (
                      <Check className="w-3 h-3 text-[var(--cv-gain)]" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    <span>{copiedStartCmd ? "Copied" : "Copy"}</span>
                  </button>
                </div>
              </div>
            )
          ) : mode === "passkey" ? (
            <div className="space-y-5">
              <div>
                <h2 className="text-[20px] font-semibold tracking-tight">Unlock your ledger</h2>
                <p className="text-[13px] text-[var(--cv-ink-muted)] mt-1">
                  Sign in with your hardware key, Touch ID, or browser passkey.
                </p>
              </div>

              <button
                type="button"
                disabled={busy || Boolean(webauthnError)}
                onClick={handlePasskeyLogin}
                className="w-full py-2.5 px-4 rounded-[2px] bg-[var(--cv-accent)] hover:bg-[var(--cv-accent-hover)] text-[var(--cv-accent-ink)] font-semibold text-[14px] flex items-center justify-center gap-2 disabled:opacity-60 transition-colors"
              >
                <KeyRound className="w-4 h-4" />
                <span>{busy ? "Waiting for passkey…" : "Sign in with passkey"}</span>
              </button>

              {hasLegacyPasskeys && (
                <div className="text-center">
                  <button
                    type="button"
                    disabled={Boolean(webauthnError)}
                    onClick={() => {
                      setError(null);
                      setMode("bootstrap");
                    }}
                    className="text-[12px] text-[var(--cv-ink-muted)] hover:text-[var(--cv-accent)] hover:underline disabled:opacity-60 disabled:no-underline"
                  >
                    Moved to a new address? Register with a bootstrap token
                  </button>
                </div>
              )}

              <div className="pt-2 border-t border-[var(--cv-rule)] flex items-center justify-between text-[12px]">
                <button
                  type="button"
                  disabled={Boolean(webauthnError)}
                  onClick={() => {
                    setError(null);
                    setMode("recovery");
                  }}
                  className="text-[var(--cv-accent)] font-semibold hover:underline disabled:opacity-60 disabled:no-underline"
                >
                  Use 128-bit recovery key
                </button>
                {rpId && (
                  <span className="font-mono-code text-[11px] text-[var(--cv-ink-muted)]">
                    RP: {rpId}
                  </span>
                )}
              </div>
            </div>
          ) : mode === "recovery" ? (
            <form onSubmit={handleRecoveryLogin} className="space-y-4">
              <div>
                <h2 className="text-[20px] font-semibold tracking-tight">Recover access</h2>
                <p className="text-[13px] text-[var(--cv-ink-muted)] mt-1">
                  Enter your one-time 128-bit recovery key to register a replacement passkey.
                </p>
              </div>

              <label className="block text-[12px] font-semibold text-[var(--cv-ink-muted)]">
                Recovery key
                <input
                  type="text"
                  value={recoveryKey}
                  onChange={(e) => setRecoveryKey(e.target.value)}
                  placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XX"
                  className="mt-1.5 w-full px-3 py-2 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] font-mono-code text-[13px]"
                  required
                />
              </label>

              <button
                type="submit"
                disabled={busy}
                className="w-full py-2.5 px-4 rounded-[2px] bg-[var(--cv-accent)] hover:bg-[var(--cv-accent-hover)] text-[var(--cv-accent-ink)] font-semibold text-[13px] transition-colors"
              >
                {busy ? "Verifying…" : "Verify recovery key"}
              </button>

              {hasPasskeys && (
                <div className="text-center pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setMode("passkey");
                    }}
                    className="text-[12px] text-[var(--cv-accent)] font-semibold hover:underline"
                  >
                    Back to passkey sign in
                  </button>
                </div>
              )}
            </form>
          ) : (
            <form onSubmit={handleRegisterPasskey} className="space-y-4">
              <div>
                <div className="inline-flex items-center px-2 py-0.5 rounded-full bg-[var(--cv-accent-soft)] text-[var(--cv-accent)] text-[11px] font-semibold mb-2">
                  {isRecoverySetup
                    ? "Recovery Setup"
                    : hasPasskeys
                      ? "New Address Setup"
                      : "First-Time Setup"}
                </div>
                <h2 className="text-[20px] font-semibold tracking-tight">
                  {isRecoverySetup
                    ? "Register replacement passkey"
                    : hasPasskeys
                      ? "Register passkey for this address"
                      : "Create your owner passkey"}
                </h2>
                <p className="text-[13px] text-[var(--cv-ink-muted)] mt-1 leading-relaxed">
                  {isRecoverySetup
                    ? "Your recovery key was verified. Register a new passkey to restore full access."
                    : "Generate a 15-minute bootstrap token in your terminal to bind this device."}
                </p>
              </div>

              {!isRecoverySetup && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--cv-ink-muted)]">
                      Step 1 · Generate token
                    </span>
                    <div className="inline-flex rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setCliTab("local")}
                        className={`px-2 py-0.5 rounded-[2px] ${
                          cliTab === "local"
                            ? "bg-[var(--cv-accent)] text-[var(--cv-accent-ink)] font-semibold"
                            : "text-[var(--cv-ink-muted)]"
                        }`}
                      >
                        Local CLI
                      </button>
                      <button
                        type="button"
                        onClick={() => setCliTab("docker")}
                        className={`px-2 py-0.5 rounded-[2px] ${
                          cliTab === "docker"
                            ? "bg-[var(--cv-accent)] text-[var(--cv-accent-ink)] font-semibold"
                            : "text-[var(--cv-ink-muted)]"
                        }`}
                      >
                        Docker
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface-sunken)]">
                    <code className="font-mono-code text-[11.5px] text-[var(--cv-ink)] truncate">
                      {cliCommand}
                    </code>
                    <button
                      type="button"
                      aria-label="Copy CLI command"
                      onClick={() =>
                        copyText(cliCommand, () => {
                          setCopiedCli(true);
                          setTimeout(() => setCopiedCli(false), 1600);
                        })
                      }
                      className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface-raised)] text-[11px] font-semibold hover:border-[var(--cv-accent)]"
                    >
                      {copiedCli ? (
                        <Check className="w-3 h-3 text-[var(--cv-gain)]" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      <span>{copiedCli ? "Copied" : "Copy"}</span>
                    </button>
                  </div>
                </div>
              )}

              {!isRecoverySetup && (
                <label className="block">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--cv-ink-muted)]">
                    Step 2 · Paste bootstrap token
                  </span>
                  <input
                    type="text"
                    value={bootstrapToken}
                    onChange={(e) => setBootstrapToken(e.target.value)}
                    placeholder="Paste token from terminal…"
                    className="mt-1.5 w-full px-3 py-2 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] font-mono-code text-[13px]"
                    required
                  />
                </label>
              )}

              <button
                type="submit"
                disabled={busy || Boolean(webauthnError)}
                className="w-full py-2.5 px-4 rounded-[2px] bg-[var(--cv-accent)] hover:bg-[var(--cv-accent-hover)] text-[var(--cv-accent-ink)] font-semibold text-[13px] disabled:opacity-60 transition-colors"
              >
                {busy ? "Creating passkey…" : "Register passkey"}
              </button>

              {(hasPasskeys || rpId) && (
                <div className="pt-2 border-t border-[var(--cv-rule)] flex items-center justify-between text-[11px] text-[var(--cv-ink-muted)]">
                  {hasPasskeys ? (
                    <button
                      type="button"
                      onClick={() => setMode("passkey")}
                      className="text-[12px] text-[var(--cv-accent)] font-semibold hover:underline"
                    >
                      Back to passkey sign in
                    </button>
                  ) : (
                    <span>Sign-in address: {rpId}</span>
                  )}
                </div>
              )}
            </form>
          )}

          {error && (
            <div
              role="alert"
              className="p-3 rounded-[2px] border border-[var(--cv-error)] bg-[var(--cv-error-soft)] text-[var(--cv-error)] text-[12px]"
            >
              {error}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FullBackupCard } from "./FullBackupCard";

describe("FullBackupCard", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it("hides CLI backup/restore snippets in start mode and keeps them in web mode", () => {
    const { rerender } = render(<FullBackupCard summary={null} launchMode="start" />);

    expect(screen.queryByText(/uv run chavanni backup-encrypted/i)).toBeNull();
    expect(screen.queryByText(/uv run chavanni restore/i)).toBeNull();
    expect(screen.queryByText(/uv run chavanni auth create-session/i)).toBeNull();

    rerender(<FullBackupCard summary={null} launchMode="web" />);

    expect(screen.getByText(/uv run chavanni backup-encrypted/i)).toBeTruthy();
    expect(screen.getByText(/uv run chavanni restore/i)).toBeTruthy();
    expect(screen.getByText(/uv run chavanni auth create-session/i)).toBeTruthy();
  });

  it("disables encrypted upload restore in sample mode and opens confirm dialog when valid", () => {
    const { rerender } = render(<FullBackupCard summary={null} sampleMode={true} launchMode="web" />);

    const restoreBtn = screen.getByRole("button", {
      name: /Restore from encrypted backup/i,
    }) as HTMLButtonElement;
    expect(restoreBtn.disabled).toBe(true);

    rerender(<FullBackupCard summary={null} sampleMode={false} launchMode="web" />);

    const fileInput = screen.getByLabelText(/Encrypted backup file/i) as HTMLInputElement;
    const passInput = screen.getByLabelText(/Backup passphrase/i) as HTMLInputElement;
    const fakeFile = new File(["dummy"], "backup.chavanni-backup", {
      type: "application/octet-stream",
    });
    fireEvent.change(fileInput, { target: { files: [fakeFile] } });
    fireEvent.change(passInput, { target: { value: "correct-horse-battery-staple" } });
    fireEvent.click(screen.getByRole("button", { name: /Restore from encrypted backup/i }));

    expect(screen.getByRole("dialog")).toBeTruthy();
    const confirmBtn = screen.getByRole("button", { name: /Restore backup/i }) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);

    fireEvent.click(screen.getByRole("checkbox"));
    expect(confirmBtn.disabled).toBe(false);
  });

  it("explains a file that the web server in front refused, and names the scheduler to stop", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 413 }));
    render(<FullBackupCard summary={null} launchMode="web" />);
    const file = new File(["dummy"], "backup.chavanni-backup");
    fireEvent.change(screen.getByLabelText(/Encrypted backup file/i), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText(/Backup passphrase/i), { target: { value: "a passphrase" } });
    fireEvent.click(screen.getByRole("button", { name: /Restore from encrypted backup/i }));
    expect(screen.getByText("docker compose stop scheduler")).toBeTruthy();
    expect(screen.getByText("systemctl --user stop chavanni-scheduler")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /Restore backup/i }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/web server .* because of its size/);
  });

  it("keeps passphrase on 409 error so retrying inside the open dialog succeeds", async () => {
    const sentPassphrases: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const fd = init?.body as FormData;
      sentPassphrases.push(String(fd.get("passphrase") ?? ""));
      if (sentPassphrases.length === 1) {
        return new Response(
          JSON.stringify({ detail: "A background job is currently running." }),
          { status: 409, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          restored: true,
          kind: "encrypted-full",
          source_name: "backup.chavanni-backup",
          source_version: 2,
          restored_version: 2,
          saved_current_name: "pre-restore-1",
          saved_current_verified: true,
          master_key_restored: true,
          statements_restored: 0,
          config_restored: true,
          session_preserved: true,
          reauth_required: false,
          has_matching_passkey: true,
          passkey_warning: null,
          message: "Restored backup.chavanni-backup.",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const onRestored = vi.fn();
    render(<FullBackupCard summary={null} launchMode="web" onRestored={onRestored} />);

    const fileInput = screen.getByLabelText(/Encrypted backup file/i) as HTMLInputElement;
    const passInput = screen.getByLabelText(/Backup passphrase/i) as HTMLInputElement;
    const fakeFile = new File(["dummy"], "backup.chavanni-backup", {
      type: "application/octet-stream",
    });
    fireEvent.change(fileInput, { target: { files: [fakeFile] } });
    fireEvent.change(passInput, { target: { value: "retry-passphrase-1234" } });
    fireEvent.click(screen.getByRole("button", { name: /Restore from encrypted backup/i }));

    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /Restore backup/i }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/background job/i);
    expect(passInput.value).toBe("retry-passphrase-1234");

    // Retry immediately while dialog stays open
    fireEvent.click(screen.getByRole("button", { name: /Restore backup/i }));
    await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));
    expect(sentPassphrases).toEqual(["retry-passphrase-1234", "retry-passphrase-1234"]);
    expect(passInput.value).toBe("");
  });
});

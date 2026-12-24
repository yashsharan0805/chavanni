import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { components } from "../../api/schema";
import { SecondBackupEncryption } from "./SecondBackupEncryption";

type Status = components["schemas"]["SecondBackupFolderDto"];

const status = (overrides: Partial<Status> = {}): Status => ({
  configured_path: "/media/drive",
  available: true,
  status: "ok",
  stale: false,
  limit_days: 7,
  encrypted: false,
  latest_encrypted: false,
  plain_copies: false,
  ...overrides,
});

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("SecondBackupEncryption", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends the passphrase only once it is long enough and typed twice the same", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(status({ encrypted: true }))));
    vi.stubGlobal("fetch", fetchMock);
    const onChanged = vi.fn().mockResolvedValue(undefined);
    render(<SecondBackupEncryption status={status()} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "Set a passphrase" }));
    const submit = screen.getByRole("button", { name: "Turn on encryption" });

    type("Folder passphrase", "short");
    type("Folder passphrase again", "short");
    fireEvent.click(submit);
    expect(screen.getByRole("alert")).toBeTruthy();
    type("Folder passphrase", "a long passphrase");
    type("Folder passphrase again", "a long passphrasf");
    fireEvent.click(submit);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();

    type("Folder passphrase again", "a long passphrase");
    fireEvent.click(submit);
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect([url, init.method, init.body]).toEqual([
      "/api/settings/second-backup/encryption",
      "PUT",
      JSON.stringify({ passphrase: "a long passphrase" }),
    ]);
    // It does not stay on the page.
    expect(screen.queryByLabelText("Folder passphrase")).toBeNull();
  });

  it("asks for the passphrase at once when backups are stopped without it", () => {
    render(
      <SecondBackupEncryption
        status={status({
          encrypted: true,
          status: "failed",
          encryption_error: "Enter it again.",
          latest_encrypted: true,
          plain_copies: true,
        })}
        onChanged={vi.fn()}
      />
    );
    expect(screen.getByLabelText("Folder passphrase")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Turn off encryption" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete unencrypted copies" })).toBeNull();
  });

  it("offers to delete readable copies only after an encrypted one exists", () => {
    const on = { encrypted: true, plain_copies: true };
    const { rerender } = render(<SecondBackupEncryption status={status(on)} onChanged={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Delete unencrypted copies" })).toBeNull();
    rerender(
      <SecondBackupEncryption status={status({ ...on, latest_encrypted: true })} onChanged={vi.fn()} />
    );
    expect(screen.getByRole("button", { name: "Delete unencrypted copies" })).toBeTruthy();
  });

  it("says how many readable files are left after deleting", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ deleted: 3, kept: 2 }))));
    render(
      <SecondBackupEncryption
        status={status({ encrypted: true, plain_copies: true, latest_encrypted: true })}
        onChanged={vi.fn().mockResolvedValue(undefined)}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete unencrypted copies" }));
    const dialog = within(screen.getByRole("alertdialog"));
    fireEvent.click(dialog.getByRole("button", { name: /Delete/ }));
    expect((await screen.findByRole("status")).textContent).toMatch(/still there: 2/);
  });
});

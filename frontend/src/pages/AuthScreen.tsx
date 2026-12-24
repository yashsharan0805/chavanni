import {
  Check,
  Copy,
  Database,
  FileSpreadsheet,
  KeyRound,
  Lock,
  ShieldCheck,
} from "../components/ui/icons";
import React, { useEffect, useState } from "react";
import { BrandMark } from "../components/common/BrandMark";
import { ThemeMenu } from "../components/common/ThemePicker";
import { Badge, Button, Callout, Card, Checkbox, Field, Input, SegmentedControl } from "../components/ui";

const CLI_TAB_ITEMS = [
  { value: "local", label: "Local CLI" },
  { value: "docker", label: "Docker" },
] as const;

export interface AuthScreenProps {
  hasPasskeys: boolean;
  rpId: string;
  scope?: string | null;
  dataMode?: "real" | "sample";
  launchMode?: "start" | "web";
  isDesktopApp?: boolean;
  hasLegacyPasskeys?: boolean;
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
  isDesktopApp = false,
  hasLegacyPasskeys = false,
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

  // The desktop app installs no `chavanni` command.
  const startCommandBox = !isDesktopApp && (
    <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-box border border-rule bg-surface-sunken">
      <code className="font-mono-code text-sm text-ink truncate">
        {startCommand}
      </code>
      <Button
        size="sm"
        className="shrink-0"
        aria-label="Copy chavanni start command"
        icon={copiedStartCmd ? <Check /> : <Copy />}
        onClick={() =>
          copyText(startCommand, () => {
            setCopiedStartCmd(true);
            setTimeout(() => setCopiedStartCmd(false), 1600);
          })
        }
      >
        {copiedStartCmd ? "Copied" : "Copy"}
      </Button>
    </div>
  );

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

  return (
    <div className="min-h-screen grid grid-cols-1 lg:grid-cols-[1.05fr_1fr] bg-surface text-ink">
      {/* Left Brand Showcase Vault */}
      <section className="relative overflow-hidden bg-brand text-brand-ink p-8 sm:p-12 lg:p-16 flex flex-col justify-between">
        {/* Subtle guilloche radial coin motif */}
        <svg
          aria-hidden="true"
          viewBox="0 0 600 600"
          className="pointer-events-none absolute -right-28 -bottom-28 w-[520px] h-[520px] opacity-[0.09]"
        >
          <circle cx="300" cy="300" r="270" className="stroke-brand-line" strokeWidth="1.5" fill="none" />
          <circle
            cx="300"
            cy="300"
            r="230"
            className="stroke-brand-line"
            strokeWidth="1"
            strokeDasharray="6 6"
            fill="none"
          />
          <circle cx="300" cy="300" r="190" className="stroke-brand-ink" strokeWidth="1" fill="none" />
          <circle
            cx="300"
            cy="300"
            r="145"
            className="stroke-brand-line"
            strokeWidth="1.2"
            strokeDasharray="3 5"
            fill="none"
          />
          <circle cx="300" cy="300" r="100" className="stroke-brand-ink" strokeWidth="1" fill="none" />
        </svg>

        <div className="relative z-(--z-lifted) flex items-center gap-3">
          <BrandMark size={38} />
          <div>
            <div className="text-xl font-semibold tracking-tight text-brand-ink">Chavanni</div>
            <div className="text-2xs label-case tracking-label text-brand-ink-muted">
              Indian Family Wealth Ledger
            </div>
          </div>
        </div>

        <div className="relative z-(--z-lifted) my-10 lg:my-0 max-w-md space-y-6">
          <h1 className="font-serif-display text-3xl sm:text-4xl leading-display text-brand-ink">
            Your family&apos;s money, accounted on your own ledger.
          </h1>
          <p className="text-md leading-relaxed text-brand-ink-muted">
            Mutual funds, stocks, ETFs, SGBs, EPF and PPF across every family PAN. Stored on your
            computer, with tax worksheets you can check.
          </p>

          <ul className="space-y-3 pt-2 text-base text-brand-ink">
            <li className="flex items-start gap-2.5">
              <Database className="w-4 h-4 text-brand-icon shrink-0 mt-0.5" />
              <span>
                <strong className="font-semibold text-brand-ink">Private ledger:</strong>{" "}
                every transaction is kept in a dated history you can review, edit or reverse, with
                exact statement reconciliation.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <FileSpreadsheet className="w-4 h-4 text-brand-icon shrink-0 mt-0.5" />
              <span>
                <strong className="font-semibold text-brand-ink">Multi-PAN tax:</strong>{" "}
                Schedule 112A, grandfathering, harvesting and dividends across years.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <Lock className="w-4 h-4 text-brand-icon shrink-0 mt-0.5" />
              <span>
                <strong className="font-semibold text-brand-ink">Local-first:</strong>{" "}
                bulk AMFI/NSE feeds, no paid APIs, read-only MCP for AI tools.
              </span>
            </li>
          </ul>
        </div>

        <div className="relative z-(--z-lifted) text-sm text-brand-ink-subtle">
          Self-hosted · No telemetry · {" "}
          {launchMode === "start" && !hasPasskeys
            ? "Local-first & private"
            : "Passkey protected"}
        </div>
      </section>

      {/* Right Authentication Card */}
      <section className="relative flex flex-col items-center justify-center gap-4 px-6 pb-6 pt-6 sm:p-10">
        <ThemeMenu variant="secondary" className="self-end sm:absolute sm:top-5 sm:right-5" />

        <Card className="w-full max-w-md p-6 sm:p-8 space-y-5">
          {dataMode === "sample" && (
            <div role="status">
              <Callout tone="info">
                <strong>Sample data is active.</strong> Sign in to explore the made-up sample
                portfolio or leave sample data from the banner inside the app.
              </Callout>
            </div>
          )}
          {webauthnError && (
            <Callout tone="error">{webauthnError}</Callout>
          )}
          {issuedRecoveryKey ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-gain font-semibold text-md">
                <ShieldCheck className="w-5 h-5 shrink-0" />
                <span>Passkey registered. Save your recovery key.</span>
              </div>
              <p className="text-base text-ink-muted leading-relaxed">
                This recovery key is shown once and stored only as a one-way hash. Keep it in your
                password manager to regain access if you lose your device.
              </p>

              <div className="space-y-2">
                <div className="font-mono-code text-lg p-3.5 rounded-box border border-rule-strong bg-surface-sunken text-center tracking-wider select-all break-all">
                  {issuedRecoveryKey}
                </div>
                <Button
                  size="sm"
                  className="w-full"
                  onClick={() =>
                    copyText(issuedRecoveryKey, () => {
                      setCopiedRecovery(true);
                      setTimeout(() => setCopiedRecovery(false), 1800);
                    })
                  }
                  icon={copiedRecovery ? <Check className="text-gain" /> : <Copy />}
                >
                  <span>{copiedRecovery ? "Copied recovery key" : "Copy recovery key"}</span>
                </Button>
              </div>

              <div className="p-2.5 rounded-box border border-rule bg-surface">
                <Checkbox
                  checked={recoveryConfirmed}
                  onCheckedChange={setRecoveryConfirmed}
                  label="I have saved this recovery key in a safe place."
                />
              </div>

              <Button
                variant="primary"
                size="lg"
                className="w-full"
                disabled={!recoveryConfirmed}
                onClick={onAuthenticated}
              >
                Continue to Ledger Workbench
              </Button>
            </div>
          ) : launchMode === "start" && !isRecoverySetup && !(mode === "recovery" && hasPasskeys && !webauthnError) ? (
            hasPasskeys && !webauthnError ? (
              <div className="space-y-5">
                <div>
                  <h2 className="text-xl font-semibold tracking-tight">Unlock your ledger</h2>
                  <p className="text-base text-ink-muted mt-1">
                    Sign in with your hardware key, Touch ID, or browser passkey.
                  </p>
                </div>

                <button
                  type="button"
                  disabled={busy}
                  onClick={handlePasskeyLogin}
                  className="w-full py-2.5 px-4 rounded-box bg-accent hover:bg-accent-hover text-accent-ink font-semibold text-md flex items-center justify-center gap-2 disabled:opacity-60 motion-colors"
                >
                  <KeyRound className="w-4 h-4" />
                  <span>{busy ? "Waiting for passkey…" : "Sign in with Passkey"}</span>
                </button>

                <div className="flex items-center justify-between text-sm">
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setMode("recovery");
                    }}
                    className="text-accent font-semibold hover:underline"
                  >
                    Use 128-bit recovery key
                  </button>
                  {rpId && (
                    <span className="font-mono-code text-xs text-ink-muted">
                      RP: {rpId}
                    </span>
                  )}
                </div>

                <div className="pt-4 border-t border-rule space-y-2">
                  <p className="text-sm text-ink-muted">
                    {isDesktopApp
                      ? "Or open the Chavanni app again to sign in automatically"
                      : "Or reopen Chavanni to sign in automatically"}
                  </p>
                  {startCommandBox}
                  {!isDesktopApp && (
                    <p className="text-xs text-ink-muted">
                      (or{" "}
                      <code className="font-mono-code text-ink">
                        uv run chavanni start
                      </code>{" "}
                      for source installs)
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div>
                  <h2 className="text-xl font-semibold tracking-tight">Sign in to Chavanni</h2>
                  <p className="text-base text-ink-muted mt-1 leading-relaxed">
                    {isDesktopApp ? (
                      "Open the Chavanni app again to sign in automatically. No token or passkey is needed."
                    ) : (
                      <>
                        Run <code className="font-mono-code text-ink">chavanni start</code>{" "}
                        in your terminal (or{" "}
                        <code className="font-mono-code text-ink">
                          uv run chavanni start
                        </code>{" "}
                        for source installs) to sign in automatically — no token or passkey is needed.
                      </>
                    )}
                  </p>
                </div>

                {startCommandBox}
              </div>
            )
          ) : mode === "passkey" ? (
            <div className="space-y-5">
              <div>
                <h2 className="text-xl font-semibold tracking-tight">Unlock your ledger</h2>
                <p className="text-base text-ink-muted mt-1">
                  Sign in with your hardware key, Touch ID, or browser passkey.
                </p>
              </div>

              <Button
                variant="primary"
                size="lg"
                className="w-full"
                disabled={busy || Boolean(webauthnError)}
                onClick={handlePasskeyLogin}
                icon={<KeyRound />}
              >
                <span>{busy ? "Waiting for passkey…" : "Sign in with passkey"}</span>
              </Button>

              {hasLegacyPasskeys && (
                <div className="text-center">
                  <Button
                    variant="link"
                    size="sm"
                    disabled={Boolean(webauthnError)}
                    onClick={() => {
                      setError(null);
                      setMode("bootstrap");
                    }}
                  >
                    Moved to a new address? Register with a bootstrap token
                  </Button>
                </div>
              )}

              <div className="pt-2 border-t border-rule flex items-center justify-between text-sm">
                <Button
                  variant="link"
                  size="sm"
                  disabled={Boolean(webauthnError)}
                  onClick={() => {
                    setError(null);
                    setMode("recovery");
                  }}
                >
                  Use 128-bit recovery key
                </Button>
                {rpId && (
                  <span className="font-mono-code text-xs text-ink-muted">
                    RP: {rpId}
                  </span>
                )}
              </div>
            </div>
          ) : mode === "recovery" ? (
            <form onSubmit={handleRecoveryLogin} className="space-y-4">
              <div>
                <h2 className="text-xl font-semibold tracking-tight">Recover access</h2>
                <p className="text-base text-ink-muted mt-1">
                  Enter your one-time 128-bit recovery key to register a replacement passkey.
                </p>
              </div>

              <Field label="Recovery key">
                <Input
                  type="text"
                  size="lg"
                  mono
                  value={recoveryKey}
                  onChange={(e) => setRecoveryKey(e.target.value)}
                  placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XX"
                  required
                />
              </Field>

              <Button type="submit" variant="primary" size="lg" className="w-full" disabled={busy}>
                {busy ? "Verifying…" : "Verify recovery key"}
              </Button>

              {hasPasskeys && (
                <div className="text-center pt-1">
                  <Button
                    variant="link"
                    size="sm"
                    onClick={() => {
                      setError(null);
                      setMode("passkey");
                    }}
                  >
                    Back to passkey sign in
                  </Button>
                </div>
              )}
            </form>
          ) : (
            <form onSubmit={handleRegisterPasskey} className="space-y-4">
              <div>
                <Badge tone="accent" className="mb-2">
                  {isRecoverySetup
                    ? "Recovery Setup"
                    : hasPasskeys
                      ? "New Address Setup"
                      : "First-Time Setup"}
                </Badge>
                <h2 className="text-xl font-semibold tracking-tight">
                  {isRecoverySetup
                    ? "Register replacement passkey"
                    : hasPasskeys
                      ? "Register passkey for this address"
                      : "Create your owner passkey"}
                </h2>
                <p className="text-base text-ink-muted mt-1 leading-relaxed">
                  {isRecoverySetup
                    ? "Your recovery key was verified. Register a new passkey to restore full access."
                    : "Generate a 15-minute bootstrap token in your terminal to bind this device."}
                </p>
              </div>

              {!isRecoverySetup && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-sm font-semibold text-ink">
                      Step 1 · Generate token
                    </span>
                    <SegmentedControl
                      label="Where Chavanni runs"
                      size="sm"
                      value={cliTab}
                      onValueChange={setCliTab}
                      items={CLI_TAB_ITEMS}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-box border border-rule bg-surface-sunken">
                    {/* The command wraps rather than cuts off: it has to be read to be typed. */}
                    <code className="min-w-0 break-words font-mono-code text-sm text-ink">
                      {cliCommand}
                    </code>
                    <Button
                      size="sm"
                      aria-label="Copy CLI command"
                      onClick={() =>
                        copyText(cliCommand, () => {
                          setCopiedCli(true);
                          setTimeout(() => setCopiedCli(false), 1600);
                        })
                      }
                      icon={copiedCli ? <Check className="text-gain" /> : <Copy />}
                    >
                      <span>{copiedCli ? "Copied" : "Copy"}</span>
                    </Button>
                  </div>
                </div>
              )}

              {!isRecoverySetup && (
                <Field label="Step 2 · Paste bootstrap token">
                  <Input
                    type="text"
                    size="lg"
                    mono
                    value={bootstrapToken}
                    onChange={(e) => setBootstrapToken(e.target.value)}
                    placeholder="Paste token from terminal…"
                    required
                  />
                </Field>
              )}

              <Button
                type="submit"
                variant="primary"
                size="lg"
                className="w-full"
                disabled={busy || Boolean(webauthnError)}
              >
                {busy ? "Creating passkey…" : "Register passkey"}
              </Button>

              {(hasPasskeys || rpId) && (
              <div className="pt-2 border-t border-rule flex items-center justify-between text-xs text-ink-muted">
                {hasPasskeys ? (
                  <Button variant="link" size="sm" onClick={() => setMode("passkey")}>
                    Back to passkey sign in
                  </Button>
                ) : (
                  <span>Sign-in address: {rpId}</span>
                )}
              </div>
              )}
            </form>
          )}

          {error && (
            <Callout tone="error">{error}</Callout>
          )}
        </Card>
      </section>
    </div>
  );
};

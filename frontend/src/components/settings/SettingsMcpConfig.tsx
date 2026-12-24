import { Check, Copy } from "../ui/icons";
import React from "react";
import { Button, Card } from "../ui";

export const SettingsMcpConfig: React.FC<{
  httpConfigSnippet: string;
  stdioConfigSnippet: string;
  copiedKey: string | null;
  copyFailedKey: string | null;
  copyText: (key: string, text: string) => Promise<void>;
}> = ({ httpConfigSnippet, stdioConfigSnippet, copiedKey, copyFailedKey, copyText }) => (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card className="overflow-hidden">
              <div className="px-4 py-2.5 border-b border-rule bg-surface flex items-center justify-between">
                <h3 className="text-base font-semibold">
                  Remote Client Config (Streamable HTTP)
                </h3>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => copyText("http_cfg", httpConfigSnippet)}
                  icon={
                    copiedKey === "http_cfg" ? (
                      <Check className="text-gain" aria-hidden="true" />
                    ) : (
                      <Copy aria-hidden="true" />
                    )
                  }
                >
                  {copiedKey === "http_cfg" ? "Copied" : "Copy"}
                </Button>
              </div>
              {copyFailedKey === "http_cfg" && (
                <p role="status" className="px-4 pt-2 text-xs text-warning">
                  Couldn&apos;t copy automatically — select the text and copy it by hand.
                </p>
              )}
              <pre className="p-4 font-mono-code text-sm overflow-x-auto" tabIndex={0}>
                {httpConfigSnippet}
              </pre>
            </Card>

            <Card className="overflow-hidden">
              <div className="px-4 py-2.5 border-b border-rule bg-surface flex items-center justify-between">
                <div>
                  <h3 className="text-base font-semibold">Local Client Config (stdio)</h3>
                  <p className="text-xs text-ink-muted">No token required</p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => copyText("stdio_cfg", stdioConfigSnippet)}
                  icon={
                    copiedKey === "stdio_cfg" ? (
                      <Check className="text-gain" aria-hidden="true" />
                    ) : (
                      <Copy aria-hidden="true" />
                    )
                  }
                >
                  {copiedKey === "stdio_cfg" ? "Copied" : "Copy"}
                </Button>
              </div>
              {copyFailedKey === "stdio_cfg" && (
                <p role="status" className="px-4 pt-2 text-xs text-warning">
                  Couldn&apos;t copy automatically — select the text and copy it by hand.
                </p>
              )}
              {stdioConfigSnippet.includes("/path/to/chavanni") && (
                <p className="px-4 pt-2 text-xs text-ink-muted">
                  Replace <span className="font-mono-code">/path/to/chavanni</span> with the folder
                  on your computer that holds docker-compose.yml.
                </p>
              )}
              <pre className="p-4 font-mono-code text-sm overflow-x-auto" tabIndex={0}>
                {stdioConfigSnippet}
              </pre>
            </Card>
          </div>
  );

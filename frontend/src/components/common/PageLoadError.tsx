import React from "react";
import { RightPanel } from "../shell/RightPanel";
import { Button, Card } from "../ui";

interface PageLoadErrorBoundaryProps {
  /** Changing this value clears a previous load error (for example when the user switches tabs). */
  resetKey?: string;
  /** Show the error in the slide-over panel on phones instead of beside the page. */
  panel?: { title: string; onClose: () => void };
  children: React.ReactNode;
}

interface PageLoadErrorBoundaryState {
  error: Error | null;
}

/**
 * Catches a failed page/chunk import (for example an old tab asking for a file an update replaced)
 * and shows a clear message with a reload button instead of a blank screen.
 */
export class PageLoadErrorBoundary extends React.Component<
  PageLoadErrorBoundaryProps,
  PageLoadErrorBoundaryState
> {
  state: PageLoadErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): PageLoadErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error("Page failed to load", error);
  }

  componentDidUpdate(prevProps: PageLoadErrorBoundaryProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render() {
    if (!this.state.error) return this.props.children;
    const message = (
      <Card
        role="alert"
        className={`p-6 space-y-3 text-center ${this.props.panel ? "" : "max-w-xl mx-auto"}`}
      >
        <h2 className="text-lg font-semibold text-ink">
          This page could not be loaded
        </h2>
        <p className="text-base text-ink-muted leading-relaxed">
          An update may have replaced the app files while this tab was open. Reload to get the
          latest version.
        </p>
        <Button variant="primary" onClick={() => window.location.reload()}>
          Reload page
        </Button>
      </Card>
    );
    if (!this.props.panel) return message;
    return (
      <RightPanel open title={this.props.panel.title} onClose={this.props.panel.onClose}>
        {message}
      </RightPanel>
    );
  }
}

import React from "react";
import { Card } from "../ui";

export const EmptyState: React.FC<{
  title: string;
  children: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}> = ({ title, children, action, className = "" }) => (
  <Card className={`p-5 sm:p-6 space-y-2.5 ${className}`}>
    <h2 className="font-serif-display text-xl leading-tight text-ink">
      {title}
    </h2>
    <div className="text-base text-ink-muted leading-relaxed max-w-2xl">
      {children}
    </div>
    {action && <div className="pt-1 flex flex-wrap items-center gap-2">{action}</div>}
  </Card>
);

import { ArrowRight, Target, User2 } from "lucide-react";
import type { Action } from "@/data/reports";
import { cn } from "@/lib/utils";

const priorityStyles: Record<Action["priority"], string> = {
  Crítica: "border-primary/30 bg-primary/15 text-primary",
  Alta: "border-primary/20 bg-primary/10 text-primary",
  Média: "border-border bg-muted text-muted-foreground",
};

export function ActionCard({ action, index }: { action: Action; index: number }) {
  return (
    <article className="panel rounded-xl p-4 sm:p-5 min-w-0 max-w-full">
      <div className="flex items-start justify-between gap-3 min-w-0">
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-mono text-xs text-muted-foreground shrink-0">
            {String(index + 1).padStart(2, "0")}
          </span>
          <h4 className="text-sm font-semibold text-foreground break-words min-w-0">{action.title}</h4>
        </div>
        <span
          className={cn(
            "shrink-0 rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider",
            priorityStyles[action.priority],
          )}
        >
          {action.priority}
        </span>
      </div>

      <p className="mt-3 text-sm leading-relaxed text-muted-foreground break-words">{action.detail}</p>

      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-3 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5 break-words min-w-0">
          <User2 className="size-3.5 shrink-0" /> {action.owner}
        </span>
        <span className="flex items-center gap-1.5 break-words min-w-0">
          <Target className="size-3.5 shrink-0" /> {action.horizon}
        </span>
        <span className="sm:ml-auto flex items-center gap-1.5 font-medium text-primary break-words min-w-0">
          <ArrowRight className="size-3.5 shrink-0" /> {action.expected}
        </span>
      </div>
    </article>
  );
}
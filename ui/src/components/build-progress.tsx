import type { TreeResponse } from "../lib/contract";

// Phase 10.11: where a build is, in two honest numbers. Topics and lessons are counted against the topics KNOWN so far,
// so the totals can grow while the map is still branching; the layer line says how deep the map has got.
function phaseLabel(status: TreeResponse["run"]["status"]): string {
  switch (status) {
    case "constructing":
      return "Mapping topics";
    case "constructed":
      return "Writing lessons";
    case "done":
      return "Ready";
    case "halted":
      return "Paused";
    case "failed":
      return "Stopped";
  }
}

function Bar({ label, value, total }: { label: string; value: number; total: number }) {
  const percent = total === 0 ? 0 : Math.min(100, Math.round((value / total) * 100));
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-[11px] text-subtle">
        <span>{label}</span>
        <span>
          {value} of {total}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={value}
        className="h-1.5 overflow-hidden rounded-full bg-rule"
      >
        <div className="h-full rounded-full bg-gold transition-[width] duration-500" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

export function BuildProgress({ tree, nodeCount, deepest }: { tree: TreeResponse; nodeCount: number; deepest: number }) {
  const { run, stats } = tree;
  const mapped = stats.nodesDone + stats.nodesFailed;
  const lessons = stats.articlesDone + stats.articlesFailed;
  return (
    <section aria-label="Build progress" className="parchment-card space-y-3 rounded-xl p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-serif text-base font-semibold text-ink">{phaseLabel(run.status)}</h2>
        <span className="text-[11px] text-faint">
          Layer {Math.min(deepest, run.maxDepth)} of {run.maxDepth}
        </span>
      </div>
      <Bar label="Topics mapped" value={mapped} total={nodeCount} />
      <Bar label="Lessons written" value={lessons} total={Math.max(nodeCount, lessons)} />
    </section>
  );
}

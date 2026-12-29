import {
  THREAD_SEARCH_STATUS_FILTERS,
  type ThreadSearchStatusFilter,
} from "@t3tools/client-runtime/state/thread-search";
import { useGT } from "gt-react";

import { Toggle, ToggleGroup } from "./ui/toggle-group";

export function SearchStatusFilter(props: {
  readonly value: ThreadSearchStatusFilter;
  readonly onChange: (value: ThreadSearchStatusFilter) => void;
  readonly className?: string;
}) {
  const gt = useGT();
  const labels: Record<ThreadSearchStatusFilter, string> = {
    all: gt({ context: "thread search status filter" })`All`,
    active: gt({ context: "thread search status filter" })`Active`,
    settled: gt({ context: "thread search status filter" })`Settled`,
    archived: gt({ context: "thread search status filter" })`Archived`,
  };
  return (
    <div className={props.className}>
      <ToggleGroup
        value={[props.value]}
        onValueChange={(next) => {
          const picked = next[0];
          if (picked && THREAD_SEARCH_STATUS_FILTERS.includes(picked as ThreadSearchStatusFilter)) {
            props.onChange(picked as ThreadSearchStatusFilter);
          }
        }}
        aria-label={gt`Filter chats by status`}
        variant="segmented"
        size="segmented"
      >
        {THREAD_SEARCH_STATUS_FILTERS.map((status) => (
          <Toggle key={status} value={status} onPointerDown={(event) => event.preventDefault()}>
            {labels[status]}
          </Toggle>
        ))}
      </ToggleGroup>
    </div>
  );
}

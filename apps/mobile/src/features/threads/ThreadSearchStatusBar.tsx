import {
  THREAD_SEARCH_STATUS_FILTERS,
  type ThreadSearchStatusFilter,
} from "@t3tools/client-runtime/state/thread-search";
import { useGT } from "gt-react-native";

import { SegmentedControl } from "../../components/ui/SegmentedControl";

export function ThreadSearchStatusBar(props: {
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
    <SegmentedControl
      options={THREAD_SEARCH_STATUS_FILTERS.map((value) => ({ value, label: labels[value] }))}
      selected={props.value}
      onSelect={props.onChange}
      size="compact"
      {...(props.className === undefined ? {} : { className: props.className })}
    />
  );
}

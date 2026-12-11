import { Collapse, Table, Text, defineColumns } from '@capra/core';
import { useMemo } from 'react';
import { formatBytesIn, unitForColumn } from '../../domain/format';
import type { UnmappedOutput, UnmappedReason } from '../../domain/mapping';

type UnmappedItem = UnmappedOutput & { id: string };

function reasonLabel(reason: UnmappedReason): string {
  switch (reason) {
    case 'unknownOutput':
      return 'Not a known Cribl Lake Destination';
    case 'dynamicDataset':
      return 'Dataset is chosen per event (dynamic)';
    case 'invalidRow':
      return 'Metric row without output or day';
    default: {
      const unhandled: never = reason;
      throw new Error(`Unhandled reason: ${String(unhandled)}`);
    }
  }
}

export function UnmappedOutputs({ outputs }: { outputs: UnmappedOutput[] }) {
  const items = useMemo<UnmappedItem[]>(
    () => outputs.map((output) => ({ ...output, id: `${output.groupId}\u0000${output.output}\u0000${output.reason}` })),
    [outputs],
  );
  const unit = unitForColumn(items.map((item) => item.bytes));
  const columns = useMemo(
    () =>
      defineColumns<UnmappedItem>([
        { id: 'groupId', label: 'Worker Group' },
        { id: 'output', label: 'Output' },
        { id: 'reason', label: 'Why it is not attributed', render: (value) => reasonLabel(value) },
        { id: 'bytes', label: 'Uncompressed bytes', render: (value) => formatBytesIn(value, unit) },
      ]),
    [unit],
  );

  if (items.length === 0) return null;
  return (
    <Collapse title={`Bytes not attributed to a Dataset (${items.length})`} headingLevel={2}>
      <Text as="p" variant="body-sm-normal" color="secondary">
        These outputs reported bytes, but the App cannot tell which Dataset they went to. They are not part of any ratio.
      </Text>
      <Table aria-label="Unattributed outputs" items={items} columns={columns} visibleColumns={columns.map((column) => column.id)} density="compact" />
    </Collapse>
  );
}

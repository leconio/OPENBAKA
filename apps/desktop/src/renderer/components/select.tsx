import * as RadixSelect from '@radix-ui/react-select';
import type { ReactNode } from 'react';

function Chevron() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="m4 6 4 4 4-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Select({
  id,
  label,
  value,
  onValueChange,
  children,
  className,
}: {
  id: string;
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <RadixSelect.Root value={value} onValueChange={onValueChange}>
      <RadixSelect.Trigger
        id={id}
        className={['ui-select-trigger', className].filter(Boolean).join(' ')}
        aria-label={label}
      >
        <RadixSelect.Value />
        <RadixSelect.Icon className="ui-select-chevron">
          <Chevron />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content className="ui-select-content" position="popper" sideOffset={4}>
          <RadixSelect.Viewport className="ui-select-viewport">{children}</RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
}

export function SelectOption({ value, label }: { value: string; label: ReactNode }) {
  return (
    <RadixSelect.Item
      value={value}
      className="ui-select-item"
      {...({ 'data-value': value } as Record<string, string>)}
    >
      <RadixSelect.ItemText>{label}</RadixSelect.ItemText>
      <RadixSelect.ItemIndicator className="ui-select-check">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m5 12 4 4L19 6" fill="none" stroke="currentColor" strokeWidth="2" />
        </svg>
      </RadixSelect.ItemIndicator>
    </RadixSelect.Item>
  );
}

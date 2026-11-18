import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Icon } from './icon.js';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: string;
  icon?: string;
  label?: ReactNode;
};

export function Button({ variant, icon, label, className = '', children, ...rest }: ButtonProps) {
  return (
    <button type="button" className={[variant, className].filter(Boolean).join(' ')} {...rest}>
      {icon ? <Icon name={icon} /> : null}
      {label ? <span>{label}</span> : null}
      {children}
    </button>
  );
}

export function IconButton({
  icon,
  label,
  variant = 'icon-button ghost',
  ...rest
}: Omit<ButtonProps, 'label' | 'children'> & { label: string }) {
  return (
    <button type="button" className={variant} aria-label={label} title={label} {...rest}>
      {icon ? <Icon name={icon} /> : null}
    </button>
  );
}

/**
 * Button — primary / accent / secondary / soft / ghost / quiet / danger /
 * dangerSoft × sm / md / lg.
 *
 * Source: 04-UI-SPEC.md §Component Inventory → Button (variants × size matrix).
 * Visual contract: --radius corners; native :focus-visible 1.5px accent ring.
 */

import React from 'react';
import styles from './Button.module.css';

type Kind = 'primary' | 'accent' | 'secondary' | 'soft' | 'ghost' | 'quiet' | 'danger' | 'dangerSoft';
type Size = 'sm' | 'md' | 'lg';

interface ButtonProps {
  children?: React.ReactNode;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  kind?: Kind;
  size?: Size;
  icon?: React.ReactNode;
  disabled?: boolean;
  fullWidth?: boolean;
  type?: 'button' | 'submit';
  'aria-label'?: string;
  'aria-disabled'?: boolean;
  /** Toggle/segmented selection state — also drives the pressed visual. */
  'aria-pressed'?: boolean;
  /** A menu trigger (261120): the menu it opens, and whether it is open. */
  'aria-haspopup'?: 'menu';
  'aria-expanded'?: boolean;
  style?: React.CSSProperties;
  className?: string;
  title?: string;
  /** Take the keyboard focus when it appears (it replaced what had it). */
  autoFocus?: boolean;
  /** Tutorial spotlight anchor (260728) — see components/tutorial. */
  'data-tutorial'?: string;
}

export function Button({
  children,
  onClick,
  kind = 'primary',
  size = 'md',
  icon,
  disabled,
  fullWidth,
  type = 'button',
  style,
  className,
  title,
  ...rest
}: ButtonProps): React.ReactElement {
  const cls = [
    styles.button,
    styles[size],
    styles[kind],
    fullWidth ? styles.fullWidth : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      type={type}
      className={cls}
      onClick={onClick}
      disabled={disabled}
      style={style}
      title={title}
      autoFocus={rest.autoFocus}
      aria-label={rest['aria-label']}
      aria-disabled={rest['aria-disabled']}
      aria-pressed={rest['aria-pressed']}
      aria-haspopup={rest['aria-haspopup']}
      aria-expanded={rest['aria-expanded']}
      // Must reach the real DOM: the tutorial finds its spotlight targets via
      // document.querySelector('[data-tutorial=...]'). Declaring the prop
      // without forwarding it left the say-hello step highlighting nothing.
      data-tutorial={rest['data-tutorial']}
    >
      {icon}
      {children}
    </button>
  );
}

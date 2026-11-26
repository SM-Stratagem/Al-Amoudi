import { createElement } from 'react';
import { cva } from 'class-variance-authority';

const buttonVariants = cva('ui-button', {
  variants: {
    variant: {
      default: 'primary',
      outline: 'ui-button-outline',
      ghost: 'ui-button-ghost',
    },
  },
  defaultVariants: { variant: 'outline' },
});

export function Button({ variant, className, ...props }) {
  return createElement('button', {
    type: 'button',
    className: [buttonVariants({ variant }), className].filter(Boolean).join(' '),
    ...props,
  });
}

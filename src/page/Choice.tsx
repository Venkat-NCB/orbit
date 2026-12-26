import { useId } from 'react';

export interface Option<T> {
  value: T;
  name: string;
  /** Why it cannot be chosen now. */
  closed?: string | false;
}

/** One question with a few answers side by side. */
export function Choice<T extends string | number | boolean>(props: {
  title: string;
  options: Option<T>[];
  value: T | null;
  onChoose(value: T): void;
}) {
  const id = useId();
  const { title, options, value, onChoose } = props;
  const closed = options.find((option) => option.closed)?.closed;
  return (
    <div className="choice" role="group" aria-labelledby={id}>
      <span id={id} className="choice-title">
        {title}
      </span>
      <div className="options">
        {options.map((option) => (
          <button
            key={String(option.value)}
            type="button"
            aria-pressed={option.value === value}
            disabled={!!option.closed}
            onClick={() => onChoose(option.value)}
          >
            {option.name}
          </button>
        ))}
        {closed && <span className="quiet">{closed}</span>}
      </div>
    </div>
  );
}

import { useId, type InputHTMLAttributes, type ReactNode } from "react";

interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
  error?: string | null;
  labelSlot?: ReactNode;
  rightSlot?: ReactNode;
}

export function TextField({
  label,
  hint,
  error,
  labelSlot,
  rightSlot,
  id,
  name,
  className = "",
  ...rest
}: TextFieldProps) {
  const fallbackId = useId();
  const slug = label
    ? label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    : "";
  const inputId = id || (slug ? `ep-field-${slug}-${fallbackId}` : fallbackId);

  return (
    <div className="flex flex-col gap-1.5 w-full">
      {label &&
        (labelSlot ? (
          <div className="flex items-center gap-1.5">
            <label htmlFor={inputId} className="text-xs font-medium text-secondary">
              {label}
            </label>
            {labelSlot}
          </div>
        ) : (
          <label htmlFor={inputId} className="text-xs font-medium text-secondary">
            {label}
          </label>
        ))}
      <div className="relative flex items-center">
        <input
          id={inputId}
          name={name ?? inputId}
          className={`ep-glass-input w-full h-10 px-3.5 text-sm text-primary placeholder:text-muted rounded-xl focus:outline-none ${
            error ? "ring-2 ring-bad/60" : ""
          } ${rightSlot ? "pe-10" : ""} ${className}`}
          {...rest}
        />
        {rightSlot && (
          <div className="absolute end-2.5 flex items-center">{rightSlot}</div>
        )}
      </div>
      {error ? (
        <p className="text-xs text-bad">{error}</p>
      ) : hint ? (
        <p className="text-xs text-muted">{hint}</p>
      ) : null}
    </div>
  );
}

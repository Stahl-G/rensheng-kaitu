import { useRef } from "react";
import css from "./Prototype.module.css";

export function LocalizedFilePicker({
  label,
  file,
  accept,
  disabled,
  onSelect,
}: {
  label: string;
  file?: File | null;
  accept: string;
  disabled?: boolean;
  onSelect: (selected: File | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div>
      <button type="button" className={css.btn} disabled={disabled} onClick={() => input.current?.click()}>
        {label}
      </button>
      <input
        ref={input}
        hidden
        type="file"
        accept={accept}
        disabled={disabled}
        onChange={(event) => onSelect(event.target.files?.[0] ?? null)}
      />
      {file && <span> {file.name}</span>}
    </div>
  );
}

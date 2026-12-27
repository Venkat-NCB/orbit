import { useState } from 'react';

const address = () => location.origin + location.pathname;

/** Copies the page's address, or shows it to be copied by hand where the browser will not. */
export function CopyLink() {
  const [copied, setCopied] = useState<'no' | 'yes' | 'by hand'>('no');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address());
      setCopied('yes');
    } catch {
      setCopied('by hand');
    }
  };
  if (copied === 'by hand') {
    return (
      <label className="field">
        Copy this address
        <input type="text" readOnly value={address()} onFocus={(event) => event.target.select()} />
      </label>
    );
  }
  return (
    <button type="button" onClick={() => void copy()}>
      {copied === 'yes' ? 'Link copied' : 'Copy the link'}
    </button>
  );
}

import { slowText } from './rates.ts';
import { useSessionState } from './useSession.ts';

export function LowRate() {
  const text = slowText(useSessionState());
  return text && <span className="warning">{text}</span>;
}

import { slowText } from './rates.ts';
import { useSessionState } from './useSession.ts';

export function LowRate() {
  const state = useSessionState();
  const text = slowText({ ...state, path: state.model?.kind === 'ready' ? state.model.path : 'none' });
  return text && <span className="warning">{text}</span>;
}

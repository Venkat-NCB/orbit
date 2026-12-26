import { useSessionState } from './useSession.ts';

const ENOUGH = 20;

export function LowRate() {
  const { readingsPerSecond } = useSessionState();
  if (readingsPerSecond === null || readingsPerSecond >= ENOUGH) return null;
  return <span className="warning">Fewer than 20 readings a second. More light on your face may help.</span>;
}

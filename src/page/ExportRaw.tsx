import { fileStart, saveFile } from './saveFile.ts';
import { useSession } from './useSession.ts';

export function ExportRaw() {
  const session = useSession();
  const save = () => saveFile(`${fileStart(session.synthetic)}-raw-eye-numbers.json`, 'application/json', session.exportRaw());
  return (
    <button type="button" onClick={save}>
      Export raw eye numbers
    </button>
  );
}

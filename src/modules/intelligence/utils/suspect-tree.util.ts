export interface NormalizedSuspectRow {
  field_key: string;
  field_label: string;
  value: string;
  note?: string;
}

/** Gumonlanuvchi daraxtini (tekis qatorlar yoki eski ichma-ich ko'rinish) yagona qatorlarga aylantirish */
export function extractSuspectRows(suspectTree: unknown): NormalizedSuspectRow[] {
  if (!suspectTree || !Array.isArray(suspectTree)) return [];
  const rows: NormalizedSuspectRow[] = [];

  for (const item of suspectTree) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;

    if (obj.field_key !== undefined || (obj.value !== undefined && !obj.children)) {
      const val = typeof obj.value === 'string' ? obj.value.trim() : '';
      if (val) {
        rows.push({
          field_key: typeof obj.field_key === 'string' ? obj.field_key : 'other_info',
          field_label:
            typeof obj.field_label === 'string'
              ? obj.field_label
              : typeof obj.label === 'string'
                ? obj.label
                : 'Gumonlanuvchi belgisi',
          value: val,
          note: typeof obj.note === 'string' ? obj.note : undefined,
        });
      }
    } else if (Array.isArray(obj.children)) {
      const walk = (nodes: unknown[], path: string[] = []) => {
        for (const n of nodes) {
          if (!n || typeof n !== 'object') continue;
          const nodeObj = n as Record<string, unknown>;
          const rawText =
            typeof nodeObj.label === 'string'
              ? nodeObj.label
              : typeof nodeObj.value === 'string'
                ? nodeObj.value
                : '';
          const text = rawText.trim();
          const nextPath = text ? [...path, text] : path;
          if (Array.isArray(nodeObj.children) && nodeObj.children.length > 0) {
            walk(nodeObj.children, nextPath);
          } else if (text) {
            const pathStr = nextPath.join(' ').toLowerCase();
            let inferredKey = 'other_info';
            if (pathStr.includes('telegram') && pathStr.includes('id')) inferredKey = 'telegram_id';
            else if (pathStr.includes('telegram') || text.startsWith('@'))
              inferredKey = 'telegram_username';
            else if (pathStr.includes('telefon') || pathStr.includes('phone'))
              inferredKey = 'phone_number';
            else if (pathStr.includes('karta') || pathStr.includes('card'))
              inferredKey = 'card_number';
            else if (pathStr.includes('instagram')) inferredKey = 'instagram_username';
            else if (pathStr.includes('ip')) inferredKey = 'ip_address';
            else if (pathStr.includes('kripto') || pathStr.includes('wallet'))
              inferredKey = 'crypto_wallet';

            rows.push({
              field_key: inferredKey,
              field_label: path[0] || 'Gumonlanuvchi',
              value: text,
              note: nextPath.join(' ➔ '),
            });
          }
        }
      };
      walk([obj]);
    }
  }

  return rows;
}

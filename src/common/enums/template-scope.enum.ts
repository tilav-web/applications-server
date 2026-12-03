export enum TemplateScope {
  /** 1. Umumiy — ham Ariza, ham Aniqlangan jinoyat uchun (1 talik) */
  UNIVERSAL_SINGLE = 'UNIVERSAL_SINGLE',
  /** 2. Faqat arizalar uchun (1 talik) */
  APPLICATION_SINGLE = 'APPLICATION_SINGLE',
  /** 3. Faqat aniqlangan jinoyatlar uchun (1 talik) */
  DETECTED_CRIME_SINGLE = 'DETECTED_CRIME_SINGLE',
  /** 4. Bir nechta aniqlangan jinoyatlar uchun (Yig'ma .docx) */
  DETECTED_CRIME_BULK = 'DETECTED_CRIME_BULK',
  /** 5. Bir nechta arizalar uchun (Yig'ma .docx) */
  APPLICATION_BULK = 'APPLICATION_BULK',
}

export const TEMPLATE_SCOPE_VALUES: readonly TemplateScope[] = [
  TemplateScope.UNIVERSAL_SINGLE,
  TemplateScope.APPLICATION_SINGLE,
  TemplateScope.DETECTED_CRIME_SINGLE,
  TemplateScope.DETECTED_CRIME_BULK,
  TemplateScope.APPLICATION_BULK,
] as const;

export function isBulkTemplateScope(scope?: TemplateScope | string | null): boolean {
  return scope === TemplateScope.APPLICATION_BULK || scope === TemplateScope.DETECTED_CRIME_BULK;
}

import { Injectable, Logger } from '@nestjs/common';
import Docxtemplater from 'docxtemplater';
import PizZip from 'pizzip';

import { cyrillicToLatin, latinToCyrillic } from '../utils/transliterate.util';

interface DocxtemplaterSubError {
  message?: string;
  explanation?: string;
}

interface DocxtemplaterError {
  message?: string;
  properties?: {
    errors?: DocxtemplaterSubError[];
  };
}

interface DocxtemplaterScopeContext {
  scopeList?: unknown[];
  num?: number;
}

export interface RenderTemplateOptions {
  sourceScript?: 'lotin' | 'krill';
  targetScript?: 'lotin' | 'krill';
}

const FORBIDDEN_TAG_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DOCX_ENTRIES = 500;
const MAX_DOCX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB ZIP-bomb himoyasi

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function encodeXmlEntities(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function transliterateSegmentPreservingTags(text: string, targetScript: 'lotin' | 'krill'): string {
  if (!text) return '';
  return targetScript === 'krill' ? latinToCyrillic(text) : cyrillicToLatin(text);
}

/**
 * Paragraf (<w:p>) ichidagi <w:t> node'larning statik matnini {{...}} teglarga
 * (hatto u bir nechta <w:t> run'lar orasida bo'linib ketgan bo'lsa ham) tegmasdan
 * tanlangan alifboga o'giradi.
 */
function transliterateParagraphXmlPreservingMustacheTags(
  pXml: string,
  targetScript: 'lotin' | 'krill',
): string {
  const tTagRegex = /(<w:t(?: [^>]*)?>)([\s\S]*?)(<\/w:t>)/g;
  const nodes: Array<{
    openTag: string;
    decodedText: string;
    closeTag: string;
    start: number;
    end: number;
    xmlIndex: number;
    xmlLength: number;
  }> = [];

  let combined = '';
  let match: RegExpExecArray | null;
  while ((match = tTagRegex.exec(pXml)) !== null) {
    const decoded = decodeXmlEntities(match[2]);
    const start = combined.length;
    combined += decoded;
    nodes.push({
      openTag: match[1],
      decodedText: decoded,
      closeTag: match[3],
      start,
      end: combined.length,
      xmlIndex: match.index,
      xmlLength: match[0].length,
    });
  }

  if (nodes.length === 0 || !combined) return pXml;

  // {{...}} teg oraliqlarini aniqlaymiz (ularni o'zgartirmaslik uchun)
  const protectedRanges: Array<[number, number]> = [];
  const mustacheRegex = /\{\{[^{}]*\}\}/g;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = mustacheRegex.exec(combined)) !== null) {
    protectedRanges.push([tagMatch.index, tagMatch.index + tagMatch[0].length]);
  }

  const isProtectedIndex = (pos: number): boolean => {
    for (const [s, e] of protectedRanges) {
      if (pos >= s && pos < e) return true;
    }
    return false;
  };

  let nextXml = pXml;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    if (!node.decodedText) continue;

    // Ushbu <w:t> node ichidagi himoyalangan (tag) va oddiy (statik matn) bo'laklarni ajratamiz
    let transformed = '';
    let chunk = '';
    let chunkProtected: boolean | null = null;

    for (let offset = 0; offset < node.decodedText.length; offset++) {
      const globalPos = node.start + offset;
      const prot = isProtectedIndex(globalPos);
      if (chunkProtected === null) {
        chunkProtected = prot;
        chunk = node.decodedText[offset];
      } else if (prot === chunkProtected) {
        chunk += node.decodedText[offset];
      } else {
        transformed += chunkProtected
          ? chunk
          : transliterateSegmentPreservingTags(chunk, targetScript);
        chunkProtected = prot;
        chunk = node.decodedText[offset];
      }
    }
    if (chunk) {
      transformed += chunkProtected
        ? chunk
        : transliterateSegmentPreservingTags(chunk, targetScript);
    }

    if (transformed === node.decodedText) continue;

    const needsPreserveSpace =
      transformed.startsWith(' ') ||
      transformed.endsWith(' ') ||
      node.openTag.includes('xml:space="preserve"');
    const openTag = needsPreserveSpace ? '<w:t xml:space="preserve">' : node.openTag;
    const replacementXml = `${openTag}${encodeXmlEntities(transformed)}${node.closeTag}`;

    nextXml =
      nextXml.substring(0, node.xmlIndex) +
      replacementXml +
      nextXml.substring(node.xmlIndex + node.xmlLength);
  }

  return nextXml;
}

@Injectable()
export class DocxEngineService {
  private readonly logger = new Logger(DocxEngineService.name);

  private assertSafeZip(zip: PizZip): void {
    const fileNames = Object.keys(zip.files);
    if (fileNames.length > MAX_DOCX_ENTRIES) {
      throw new Error('Shablon fayli ruxsat etilgan ichki elementlar sonidan oshib ketdi');
    }
    let declaredTotalSize = 0;
    for (const name of fileNames) {
      const entry = zip.files[name] as unknown as {
        dir?: boolean;
        _data?: { uncompressedSize?: number };
      };
      if (!entry || entry.dir) continue;
      const declaredSize = Number(entry._data?.uncompressedSize ?? 0);
      if (!Number.isFinite(declaredSize) || declaredSize < 0) {
        throw new Error('Shablon fayli ichki hajm sarlavhasi yaroqsiz');
      }
      declaredTotalSize += declaredSize;
      if (declaredTotalSize > MAX_DOCX_UNCOMPRESSED_BYTES) {
        throw new Error('Shablon fayli ochilgandagi hajmi ruxsat etilgan limitdan oshib ketdi');
      }
    }

    let totalSize = 0;
    for (const name of fileNames) {
      const entry = zip.files[name];
      if (!entry || entry.dir) continue;
      const content = entry.asUint8Array();
      totalSize += content.byteLength;
      if (totalSize > MAX_DOCX_UNCOMPRESSED_BYTES) {
        throw new Error('Shablon fayli ochilgandagi hajmi ruxsat etilgan limitdan oshib ketdi');
      }
    }
  }

  private lookupInSingleObject(
    target: unknown,
    rawTag: string,
  ): { found: boolean; value: unknown } {
    if (!target || typeof target !== 'object') {
      return { found: false, value: undefined };
    }
    const obj = target as Record<string, unknown>;

    // 1. To'g'ridan-to'g'ri kalit (flat key)
    if (
      Object.prototype.hasOwnProperty.call(obj, rawTag) &&
      obj[rawTag] !== undefined &&
      obj[rawTag] !== null
    ) {
      return { found: true, value: obj[rawTag] };
    }

    // 2. Nuqta orqali bog'langan yo'l (masalan: citizen.district.name)
    if (!rawTag.includes('.')) {
      return { found: false, value: undefined };
    }

    const parts = rawTag.split('.');
    let current: unknown = obj;
    for (const part of parts) {
      if (FORBIDDEN_TAG_SEGMENTS.has(part)) {
        return { found: true, value: '' };
      }
      if (current === null || current === undefined || typeof current !== 'object') {
        return { found: false, value: undefined };
      }
      if (!Object.prototype.hasOwnProperty.call(current, part)) {
        return { found: false, value: undefined };
      }
      current = (current as Record<string, unknown>)[part];
    }

    if (current === undefined || current === null) {
      return { found: true, value: '' };
    }
    return { found: true, value: current };
  }

  private createDocxParser(rawTag: string) {
    const tag = rawTag.trim();
    return {
      get: (
        scope: Record<string, unknown> | null | undefined,
        context?: DocxtemplaterScopeContext,
      ): unknown => {
        if (tag === '.') return scope ?? '';
        if (!tag || FORBIDDEN_TAG_SEGMENTS.has(tag)) return '';
        if (tag.split('.').some((seg) => FORBIDDEN_TAG_SEGMENTS.has(seg))) return '';

        // 1. Avval joriy (eng ichki) scope ichidan qidiramiz
        const direct = this.lookupInSingleObject(scope, tag);
        if (direct.found) {
          return direct.value;
        }

        // 2. Ichma-ich sikllarda (masalan: {{#by_district}}{{#items}}...{{/items}}{{/by_district}})
        // ota scope va root context kalitlariga ham murojaat qilish imkonini beramiz
        const scopeList = context?.scopeList;
        if (Array.isArray(scopeList) && scopeList.length > 0) {
          for (let i = scopeList.length - 1; i >= 0; i--) {
            const candidate = scopeList[i];
            if (candidate === scope) continue;
            const res = this.lookupInSingleObject(candidate, tag);
            if (res.found) {
              return res.value;
            }
          }
        }

        return '';
      },
    };
  }

  /**
   * Shablon ZIP ichidagi statik Word XML matnlarini ({{...}} teglarni buzmasdan)
   * tanlangan alifboga o'giradi.
   */
  private transliterateZipStaticText(zip: PizZip, targetScript: 'lotin' | 'krill'): void {
    const xmlParts = Object.keys(zip.files).filter(
      (name) =>
        name === 'word/document.xml' ||
        /^word\/header\d*\.xml$/i.test(name) ||
        /^word\/footer\d*\.xml$/i.test(name),
    );

    for (const partName of xmlParts) {
      const xml = zip.file(partName)?.asText();
      if (!xml) continue;
      const converted = xml.replace(/<w:p(?: [^>]*)?>[\s\S]*?<\/w:p>/g, (pXml) =>
        transliterateParagraphXmlPreservingMustacheTags(pXml, targetScript),
      );
      if (converted !== xml) {
        zip.file(partName, converted);
      }
    }
  }

  /**
   * Shablon buferiga berilgan context ma'lumotlarini kiritib yangi Docx buferini qaytarish
   */
  renderTemplate(
    templateBuffer: Buffer,
    contextData: Record<string, unknown>,
    options?: RenderTemplateOptions,
  ): Buffer {
    try {
      const zip = new PizZip(templateBuffer);
      this.assertSafeZip(zip);

      if (
        options?.targetScript &&
        options?.sourceScript &&
        options.sourceScript !== options.targetScript
      ) {
        this.transliterateZipStaticText(zip, options.targetScript);
      }

      const doc = new Docxtemplater(zip, {
        delimiters: { start: '{{', end: '}}' },
        paragraphLoop: true,
        linebreaks: true,
        nullGetter: () => '',
        parser: (tag) => this.createDocxParser(tag),
      });

      doc.render(contextData);

      const generatedBuffer = doc.getZip().generate({
        type: 'nodebuffer',
        compression: 'DEFLATE',
      });

      return generatedBuffer;
    } catch (error: unknown) {
      this.logger.error('Docxtemplater rendering error:', error);
      const docxErr = error as DocxtemplaterError;
      if (docxErr?.properties?.errors) {
        const errorMessages = docxErr.properties.errors
          .map((e) => e.message || e.explanation)
          .join('; ');
        throw new Error(`Shablonni to‘ldirishda xatolik: ${errorMessages}`);
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Shablonni to‘ldirishda xatolik: ${message}`);
    }
  }

  /**
   * Word fayli ichidagi barcha {{...}} teglarni aniqlash
   */
  extractTags(templateBuffer: Buffer): string[] {
    try {
      const zip = new PizZip(templateBuffer);
      this.assertSafeZip(zip);
      new Docxtemplater(zip, {
        delimiters: { start: '{{', end: '}}' },
        paragraphLoop: true,
        linebreaks: true,
      });

      const xmlParts = Object.keys(zip.files).filter(
        (name) =>
          name === 'word/document.xml' ||
          /^word\/header\d*\.xml$/i.test(name) ||
          /^word\/footer\d*\.xml$/i.test(name),
      );
      const tagRegex = /\{\{([^{}]+)\}\}/g;
      const foundTags = new Set<string>();

      for (const partName of xmlParts) {
        const rawXml = zip.file(partName)?.asText() || '';
        const plainText = rawXml.replace(/<[^>]+>/g, '');
        let match: RegExpExecArray | null;
        while ((match = tagRegex.exec(plainText)) !== null) {
          const tag = match[1].trim().replace(/^[#/^]/, '');
          if (tag && tag !== '.' && !FORBIDDEN_TAG_SEGMENTS.has(tag)) {
            foundTags.add(tag);
          }
        }
      }

      return Array.from(foundTags);
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      this.logger.warn(`extractTags ogohlantirish: ${message}`);
      return [];
    }
  }

  /**
   * Shablon sintaksisi to'g'riligini tekshirish (Validation)
   */
  validateTemplate(templateBuffer: Buffer): {
    valid: boolean;
    errors: string[];
    tags: string[];
  } {
    const errors: string[] = [];
    let tags: string[] = [];

    try {
      const zip = new PizZip(templateBuffer);
      this.assertSafeZip(zip);
      const doc = new Docxtemplater(zip, {
        delimiters: { start: '{{', end: '}}' },
        paragraphLoop: true,
        linebreaks: true,
        nullGetter: () => '',
        parser: (tag) => this.createDocxParser(tag),
      });

      doc.render({});
      tags = this.extractTags(templateBuffer);

      return {
        valid: true,
        errors: [],
        tags,
      };
    } catch (err: unknown) {
      const docxErr = err as DocxtemplaterError;
      if (docxErr?.properties?.errors) {
        for (const e of docxErr.properties.errors) {
          errors.push(e.message || e.explanation || 'Noma’lum sintaktik xatolik');
        }
      } else {
        const message = err instanceof Error ? err.message : undefined;
        errors.push(message || 'Shablon faylini o‘qishda xatolik');
      }

      return {
        valid: false,
        errors,
        tags,
      };
    }
  }
}

export function normalizeWhatsAppNumber(value: string): string | null {
  const number = value.replace(/[\s()-]/g, '');
  return /^\+[1-9][0-9]{6,14}$/.test(number) ? number : null;
}

const registrationDateFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Africa/Harare',
});

export function formatDriverRegistrationDate(value: string | null): string {
  return value ? registrationDateFormat.format(new Date(value)) : 'date unavailable';
}

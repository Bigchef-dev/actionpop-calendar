/**
 * Builds an iCal UTC timestamp that always falls inside the current month's default
 * calendar view, whatever day the suite runs on. The 15th at midday (Europe/Paris) is
 * far enough from month boundaries that no timezone shift can move it out of the grid.
 */
export function currentMonthTimestamp(hour: number): string {
  const [year, month] = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Paris',
    year: 'numeric',
    month: '2-digit',
  })
    .format(new Date())
    .split('-');
  return `${year}${month}15T${String(hour).padStart(2, '0')}0000Z`;
}

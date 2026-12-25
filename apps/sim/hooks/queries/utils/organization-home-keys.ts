/**
 * Home's widget reads for one organization. Their own root, not the organization's accounts: an
 * account setting change does not refetch the viewer's mail, while connecting or disconnecting an
 * account invalidates Home explicitly. Every read sits under the viewer's id, so a browser another
 * person signs in to never paints the previous person's cached mail or meetings.
 */
export const organizationHomeKeys = {
  all: ['organization-home'] as const,
  organization: (organizationId: string) => [...organizationHomeKeys.all, organizationId] as const,
  viewer: (organizationId: string, userId: string) =>
    [...organizationHomeKeys.organization(organizationId), userId] as const,
  email: (organizationId: string, userId: string) =>
    [...organizationHomeKeys.viewer(organizationId, userId), 'email'] as const,
  calendarDays: (organizationId: string, userId: string) =>
    [...organizationHomeKeys.viewer(organizationId, userId), 'calendar'] as const,
  calendar: (
    organizationId: string,
    userId: string,
    date: string,
    timeZone: string,
    calendars: Readonly<Record<string, string>> | undefined
  ) =>
    [
      ...organizationHomeKeys.calendarDays(organizationId, userId),
      date,
      timeZone,
      calendars ?? null,
    ] as const,
  calendars: (organizationId: string, userId: string) =>
    [...organizationHomeKeys.viewer(organizationId, userId), 'calendars'] as const,
}

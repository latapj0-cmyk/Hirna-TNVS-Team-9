// Kept apart from Icon.tsx so plain .ts modules (and their tests) can name icons without JSX.
export const PATHS = {
  dashboard: 'M4 4h7v7H4z M13 4h7v4h-7z M13 11h7v9h-7z M4 14h7v6H4z',
  driver: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21a8 8 0 0 1 16 0',
  vehicle: 'M5 17h14v-5l-2-5H7l-2 5z M5 12h14 M7 17v3 M17 17v3 M8 14.5h.01 M16 14.5h.01',
  route: 'M6 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M18 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M8.5 18.5H15a3.5 3.5 0 0 0 0-7H9a3.5 3.5 0 0 1 0-7h6.5',
  wallet: 'M4 7h15a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z M4 7V5a1 1 0 0 1 1-1h11v3 M16 13.5h.01',
  fuel: 'M5 21V5a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v16 M3 21h13 M5 11h9 M14 8h2.500l2.500 2.500V17a1.500 1.500 0 0 1-3 0v-3h-2',
  box: 'M12 3l8 4.500v9L12 21l-8-4.500v-9z M4 7.500l8 4.500 8-4.500 M12 12v9',
  users: 'M9 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7z M2.500 20a6.500 6.500 0 0 1 13 0 M16 4.500a3.500 3.500 0 0 1 0 6.500 M18 14a6.500 6.500 0 0 1 3.500 6',
  activity: 'M3 12h4l3-8 4 16 3-8h4',
  report: 'M6 3h9l4 4v14H6z M14 3v5h5 M9 17v-3 M12.500 17v-6 M16 17v-2',
  alert: 'M12 4l9 16H3z M12 10v4 M12 17h.01',
  calendar: 'M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M20 20l-4-4',
  menu: 'M4 7h16 M4 12h16 M4 17h16',
  close: 'M6 6l12 12 M18 6L6 18',
  refresh: 'M20 11a8 8 0 0 0-14.500-4L4 9 M4 4v5h5 M4 13a8 8 0 0 0 14.500 4L20 15 M20 20v-5h-5',
  inbox: 'M4 13l3-8h10l3 8v6H4z M4 13h5a3 3 0 0 0 6 0h5',
  chevron: 'M9 6l6 6-6 6',
  logout: 'M10 4H5v16h5 M15 8l4 4-4 4 M19 12H9',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 7v5l3 2',
} as const

export type IconName = keyof typeof PATHS

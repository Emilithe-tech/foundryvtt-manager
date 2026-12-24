const PATHS = {
  play: 'M7 4l13 8-13 8z', stop: 'M6 6h12v12H6z', down: 'M6 9l6 6 6-6', right: 'M9 5l7 7-7 7', left: 'M15 5l-7 7 7 7',
  search: 'M11 4a7 7 0 110 14 7 7 0 010-14zM16 16l5 5', plus: 'M12 4v16M4 12h16', check: 'M4 12.500l5.500 5.500L20 7', x: 'M5 5l14 14M19 5L5 19',
  gear: 'M12 8.500a3.500 3.500 0 110 7 3.500 3.500 0 010-7zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2',
  get: 'M12 3v12M6 10l6 6 6-6M4 21h16', grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  up: 'M12 20V5M5 12l7-7 7 7', layers: 'M12 3l9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5', again: 'M20 11a8 8 0 10-2.300 6.300M20 5v6h-6',
  library: 'M4 4h4v16H4zM10 4h4v16h-4zM16.500 5l3.500-1 3 15-3.500 1z',
  picture: 'M3 5h18v14H3zM3 16l5-5 5 5 3-3 5 5M15.500 9v.1', open: 'M13 5h6v6M19 5l-9 9M17 14v5H5V7h5', edit: 'M4 20h4L20 8l-4-4L4 16z'
};

export const icon = (name, size = 20) =>
  `<svg class="i${name === 'play' ? ' solid' : ''}" aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24"><path d="${PATHS[name]}"/></svg>`;

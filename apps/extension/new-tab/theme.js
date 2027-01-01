// Applies Sim Home's last theme, which new-tab.js stores, before the first paint, so a new tab never
// flashes the system one.
{
  const theme = localStorage.getItem('sim-home-theme')
  if (theme === 'light' || theme === 'dark') document.documentElement.style.colorScheme = theme
}

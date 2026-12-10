import { useTheme } from '../context/ThemeContext';

// Two chart series (this year / last year), checked for colour-blind separation and
// contrast against the light and dark surfaces. Text stays in the normal text colours.
export function useChartColors() {
  const { theme } = useTheme();
  const dark = theme === 'dark';
  return {
    thisYear: dark ? '#c96a3d' : '#A85631',
    lastYear: dark ? '#338ced' : '#257de0',
    grid: dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)',
    axis: dark ? '#9c9c9c' : '#666666',
    tooltipBg: dark ? '#262626' : '#ffffff',
    tooltipText: dark ? '#efefef' : '#191919',
  };
}

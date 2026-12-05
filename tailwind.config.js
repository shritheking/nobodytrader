/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      colors: {
        term: {
          bg: '#101318',
          secondary: '#171B22',
          panel: '#1D222B',
          border: '#303743',
          blue: '#2585D6',
          text: '#E6EAF0',
          muted: '#929BA8',
          bull: '#26A69A',
          bear: '#EF5350',
        },
      },
    },
  },
  plugins: [],
};

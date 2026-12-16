// The looks you can switch between in Appearance. To add one, copy a block and change it.
// "list" holds that look's shade of each list color (the names are saved on the lists, so keep them).
// Aim for a contrast of 4.5:1 or better between every text color and what it sits on.

const SANS = '"Avenir Next", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const ROUNDED = 'ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", system-ui, sans-serif';

const MOCHA_LISTS = { grape: "#6f4a63", ocean: "#40607a", sunset: "#a34a2b", mint: "#4f6658", berry: "#8c4a54", sun: "#86651b", forest: "#626c2d", slate: "#6b5347" };

export const LOOKS = {
  mocha: {
    name: "Mocha & Olive",
    display: '"Iowan Old Style", Palatino, Georgia, serif', body: SANS,
    tracking: "-0.01em", big: "40px", radius: "14px", border: "1px",
    light: {
      bg: "#f3eadb", head: "#4a342a", headInk: "#f8efe0", surface: "#fffaf0", text: "#33241c", muted: "#6d5a4a",
      line: "#e0d2bd", accent: "#5f692b", accentInk: "#fffaf0", danger: "#a13d24", listInk: "#fff8ea", list: MOCHA_LISTS
    },
    dark: {
      bg: "#261b16", head: "#3d2c23", headInk: "#f5ead9", surface: "#32251e", text: "#f5ead9", muted: "#c0ac97",
      line: "#4a392f", accent: "#b3bf6d", accentInk: "#261b16", danger: "#f29a82", listInk: "#fff8ea", list: MOCHA_LISTS
    }
  },
  greenhouse: {
    name: "Greenhouse",
    display: 'Didot, "Bodoni 72", Georgia, serif', body: SANS,
    tracking: "0", big: "40px", radius: "20px", border: "1px",
    light: {
      bg: "#e9efe3", head: "#1f4a38", headInk: "#f3f6e9", surface: "#fbfcf6", text: "#16302a", muted: "#4c6356",
      line: "#ccd8c6", accent: "#b03459", accentInk: "#ffffff", danger: "#a8321f", listInk: "#16302a",
      list: { grape: "#dfbfdc", ocean: "#a9cfe0", sunset: "#f3b89a", mint: "#97ccbb", berry: "#f3b4be", sun: "#f0cd80", forest: "#b5d49c", slate: "#c9d2c6" }
    },
    dark: {
      bg: "#0f211b", head: "#1b4233", headInk: "#f3f6e9", surface: "#193128", text: "#eaf2e2", muted: "#a3b8a9",
      line: "#2b473b", accent: "#f0a0b4", accentInk: "#2a0f18", danger: "#ff9f8c", listInk: "#f8faf0",
      list: { grape: "#6b4a70", ocean: "#35627a", sunset: "#8a4a2e", mint: "#2c675d", berry: "#8e4156", sun: "#7a601d", forest: "#3c6b45", slate: "#55655c" }
    }
  },
  market: {
    name: "Market Day",
    display: 'Futura, "Avenir Next", "Trebuchet MS", sans-serif', body: SANS,
    tracking: "-0.02em", big: "36px", radius: "8px", border: "1px",
    light: {
      bg: "#fffae6", head: "#ffd23f", headInk: "#2b2410", surface: "#ffffff", text: "#26210f", muted: "#665d3b",
      line: "#eadfb2", accent: "#c0321a", accentInk: "#ffffff", danger: "#b32610", listInk: "#26210f",
      list: { grape: "#d3b8f0", ocean: "#8fcdf0", sunset: "#ff9b54", mint: "#84d1c2", berry: "#ffb0cc", sun: "#ffd23f", forest: "#b5db62", slate: "#e0d6b4" }
    },
    dark: {
      bg: "#1e1a10", head: "#3b3113", headInk: "#ffdf6b", surface: "#2a2517", text: "#fff6d8", muted: "#c5b98c",
      line: "#453d23", accent: "#ffb02e", accentInk: "#241a00", danger: "#ff9377", listInk: "#26210f",
      list: { grape: "#bfa4dc", ocean: "#7fb9da", sunset: "#f08d48", mint: "#78c0b2", berry: "#f0a8c1", sun: "#f0c336", forest: "#a6cb57", slate: "#cfc49f" }
    }
  },
  airmail: {
    name: "Airmail",
    display: 'Rockwell, "American Typewriter", Georgia, serif', body: SANS,
    tracking: "-0.01em", big: "36px", radius: "4px", border: "2px",
    light: {
      bg: "#f7f1ea", head: "#1f46c7", headInk: "#fff6ea", surface: "#fffdf8", text: "#1b2350", muted: "#555a7b",
      line: "#1b2350", accent: "#c0301c", accentInk: "#ffffff", danger: "#b32a17", listInk: "#1b2350",
      list: { grape: "#d3c2f5", ocean: "#a9c0ff", sunset: "#ffb8a8", mint: "#a9dcc8", berry: "#f5bddb", sun: "#ffd98a", forest: "#c8dc9c", slate: "#e5dccb" }
    },
    dark: {
      bg: "#121733", head: "#2748c0", headInk: "#fff6ea", surface: "#1b2146", text: "#f4eee2", muted: "#aab0d2",
      line: "#5660a0", accent: "#ff8a73", accentInk: "#2b0d06", danger: "#ffa391", listInk: "#fff6ea",
      list: { grape: "#5c4596", ocean: "#2b49ac", sunset: "#8c3b30", mint: "#24685a", berry: "#84376a", sun: "#75540f", forest: "#4c6324", slate: "#545066" }
    }
  },
  sorbet: {
    name: "Sorbet",
    display: ROUNDED, body: 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif',
    tracking: "-0.01em", big: "36px", radius: "24px", border: "1px",
    light: {
      bg: "#fdf1f2", head: "#f5b8c6", headInk: "#4a1d3a", surface: "#fffafa", text: "#43203a", muted: "#75546a",
      line: "#eed5dc", accent: "#9c2f62", accentInk: "#ffffff", danger: "#a82422", listInk: "#43203a",
      list: { grape: "#d7c0ee", ocean: "#b4d7ee", sunset: "#ffc0a0", mint: "#b5e0cc", berry: "#f7aebf", sun: "#fbdf8e", forest: "#c9e0a9", slate: "#e6d3d8" }
    },
    dark: {
      bg: "#25141f", head: "#5a2847", headInk: "#fde3ea", surface: "#331d2b", text: "#fbebf0", muted: "#ceacbc",
      line: "#4f3244", accent: "#f59bb8", accentInk: "#3b0f26", danger: "#ff9c8f", listInk: "#fff1f4",
      list: { grape: "#674a86", ocean: "#37627d", sunset: "#8a4630", mint: "#2f6a5c", berry: "#8d3b5a", sun: "#765d1a", forest: "#526730", slate: "#6a5561" }
    }
  }
};
export const DEFAULT_LOOK = "mocha";

// Every CSS variable style.css needs for one look, by day or by night.
export function lookVars(key, dark) {
  const { display, body, tracking, big, radius, border, light, dark: night } = LOOKS[key];
  const { list, ...colors } = dark ? night : light;
  const vars = { display, body, tracking, big, radius, border };
  for (const [name, value] of Object.entries(colors)) vars[name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())] = value;
  for (const [name, value] of Object.entries(list)) vars["list-" + name] = value;
  return vars;
}

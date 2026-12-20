interface ThemeParser {
  registerOscHandler(id: number, handler: (data: string) => boolean): { dispose(): void };
}

// A palette match alone cannot distinguish Codeflare from an explicit theme.
export function attachClassicTheme(parser: ThemeParser, container: HTMLElement) {
  return parser.registerOscHandler(6973, data => {
    if (data === '1' || data === '0') container.toggleAttribute('data-codeflare-theme', data === '1');
    return true;
  });
}

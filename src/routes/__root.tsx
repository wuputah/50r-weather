import type { ReactNode } from 'react';
import { HeadContent, Link, Scripts, createRootRoute } from '@tanstack/react-router';
import { FIELD_TITLE } from '~/config/station';
import appCss from '~/styles/app.css?url';

const FAVICON_SVG =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='12' fill='%23081725'/%3E%3Crect x='27' y='10' width='10' height='44' rx='2' fill='%2364798a' stroke='%23c4a46a' stroke-width='2'/%3E%3Cpath d='M32 16v32' stroke='%23ffffff' stroke-width='2' stroke-dasharray='4 4'/%3E%3C/svg%3E";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'LFC TV' },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'icon', type: 'image/svg+xml', href: FAVICON_SVG },
    ],
  }),
  shellComponent: RootDocument,
  notFoundComponent: NotFoundComponent,
});

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function NotFoundComponent() {
  return (
    <div id="stage">
      <header>
        <b>{FIELD_TITLE}</b>
      </header>
      <main id="main" style={{ justifyContent: 'center', alignItems: 'center' }}>
        <div className="tile" style={{ maxWidth: '30em', padding: '1.4em', textAlign: 'center' }}>
          <h2>Page Not Found</h2>
          <p className="muted" style={{ margin: '0.6em 0 1.2em' }}>
            The requested view does not exist on LFC TV.
          </p>
          <Link to="/">Return to LFC TV</Link>
        </div>
      </main>
      <footer>
        Nearby observations and model forecasts are informational only. Obtain an official weather briefing
        before flight.
      </footer>
    </div>
  );
}

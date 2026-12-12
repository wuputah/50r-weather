import type { ReactNode } from 'react';
import { HeadContent, Link, Scripts, createRootRoute } from '@tanstack/react-router';
import clubLogoUrl from '~/assets/club-logo.png?url';
import { HeaderBrand } from '~/components/HeaderBar';
import appCss from '~/styles/app.css?url';

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'LFC TV' },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'icon', type: 'image/png', href: clubLogoUrl },
      { rel: 'apple-touch-icon', href: clubLogoUrl },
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
        <HeaderBrand />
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

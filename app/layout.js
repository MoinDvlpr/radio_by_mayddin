import './globals.css';

export const metadata = {
  title: 'Global Radio',
  description: 'A minimal 3D globe radio player streaming the world\'s radio stations.'
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" data-theme="light">
      <body>{children}</body>
    </html>
  );
}

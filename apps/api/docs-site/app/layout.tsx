import './globals.css'
import type { Metadata } from 'next'
import { Inter, Outfit } from 'next/font/google'
import { ThemeProvider } from '@/components/theme-provider'
import { SidebarProvider, SidebarTrigger, SidebarInset } from '@/components/ui/sidebar'
import { AppSidebar } from '@/components/app-sidebar'
import { SearchButton } from '@/components/docs/search'
import { ThemeToggle } from '@/components/docs/theme-toggle'
import { navTree } from '@/lib/docs'

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' })
const outfit = Outfit({ subsets: ['latin'], variable: '--font-display' })

export const metadata: Metadata = {
  title: { default: 'MarichiHR Documentation', template: '%s | MarichiHR Docs' },
  description: 'How MarichiHR is built and how it works: architecture, security, HR modules, payroll, integration, operations and reference.',
  icons: { icon: '/docs/icon.svg' },
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const tree = navTree()
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${inter.variable} ${outfit.variable} font-sans antialiased`}>
        <ThemeProvider attribute="class" defaultTheme="light" enableSystem disableTransitionOnChange>
          <SidebarProvider>
            <AppSidebar tree={tree} />
            <SidebarInset>
              <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b bg-background/85 px-4 backdrop-blur">
                <SidebarTrigger />
                <div className="ml-auto flex items-center gap-2"><SearchButton className="w-full sm:w-64" /><ThemeToggle /></div>
              </header>
              <main className="flex-1">{children}</main>
            </SidebarInset>
          </SidebarProvider>
        </ThemeProvider>
      </body>
    </html>
  )
}

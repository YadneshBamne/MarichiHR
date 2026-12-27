'use client'

import * as React from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ChevronRight, ExternalLink, Download } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Sidebar, useSidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem } from '@/components/ui/sidebar'
import { Logo } from '@/components/docs/logo'

export interface NavSection { slug: string; title: string; pages: { title: string; href: string }[] }

// The left menu: one collapsible group per section; the group holding the current page is open.
export function AppSidebar({ tree }: { tree: NavSection[] }) {
  const pathname = usePathname()
  const { setOpenMobile } = useSidebar()
  React.useEffect(() => { setOpenMobile(false) }, [pathname, setOpenMobile]) // on a phone the menu closes when a page is chosen
  const current = (href: string) => pathname === href || pathname === href.replace(/\/$/, '')
  return (
    <Sidebar>
      <SidebarHeader className="border-b">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link href="/">
                <Logo className="size-8 shrink-0" />
                <div className="flex flex-col gap-0.5 leading-none">
                  <span className="font-display text-base font-semibold">MarichiHR</span>
                  <span className="text-xs text-muted-foreground">Documentation</span>
                </div>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {tree.map((s) => {
                const open = s.pages.some((p) => current(p.href))
                return (
                  <Collapsible key={s.slug} defaultOpen={open || s.slug === 'start-here'} className="group/collapsible">
                    <SidebarMenuItem>
                      <CollapsibleTrigger asChild>
                        <SidebarMenuButton className="font-semibold">
                          {s.title}
                          <ChevronRight className="ml-auto size-4 transition-transform group-data-[state=open]/collapsible:rotate-90" />
                        </SidebarMenuButton>
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <SidebarMenuSub>
                          {s.pages.map((p) => (
                            <SidebarMenuSubItem key={p.href}>
                              <SidebarMenuSubButton asChild isActive={current(p.href)} className="h-auto min-h-7 whitespace-normal py-1.5 leading-snug"><Link href={p.href}>{p.title}</Link></SidebarMenuSubButton>
                            </SidebarMenuSubItem>
                          ))}
                        </SidebarMenuSub>
                      </CollapsibleContent>
                    </SidebarMenuItem>
                  </Collapsible>
                )
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="border-t text-xs">
        <Link className="flex items-center gap-2 rounded px-2 py-1 text-muted-foreground hover:text-foreground" href="/downloads/"><Download className="size-3.5" />Downloads</Link>
        <a className="flex items-center gap-2 rounded px-2 py-1 text-muted-foreground hover:text-foreground" href="/api/v1/docs/openapi.json" target="_blank" rel="noopener noreferrer"><ExternalLink className="size-3.5" />OpenAPI file</a>
      </SidebarFooter>
    </Sidebar>
  )
}

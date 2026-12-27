// The sections of the documentation, in sidebar order. A page belongs to a section by its folder under /content.
export const SECTIONS = [
  { slug: 'start-here', title: 'Start here', blurb: 'What MarichiHR is and how these docs are organised.' },
  { slug: 'architecture', title: 'Architecture', blurb: 'How the system is built: components, data, tenancy, events, notifications and the web app.' },
  { slug: 'security', title: 'Security', blurb: 'Sign-in, roles and permissions, encryption, audit and API protection.' },
  { slug: 'modules', title: 'HR modules', blurb: 'Employees, leave, attendance, devices, hiring, performance, workplace and more.' },
  { slug: 'payroll', title: 'Payroll and money', blurb: 'The payroll engine, statutory tax, payslips, payment files and accounting export.' },
  { slug: 'integration', title: 'Integration and API', blurb: 'The REST API, webhooks, automation, single sign-on and outside services.' },
  { slug: 'operations', title: 'Operations', blurb: 'Deployment, configuration, backups, the test company, monitoring and testing.' },
  { slug: 'reference', title: 'Reference', blurb: 'Glossary, FAQ, the technical questionnaire answers and known limits.' },
] as const

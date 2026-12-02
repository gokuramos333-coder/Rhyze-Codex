export const site = {
  name: 'Rhyze Fitness',
  versionLabel: 'Rhyze Fitness',
  tagline: 'In Rhythm, We Rise',
  url: 'https://www.rhyzefitness.com',
  description:
    'A boutique movement studio offering dance, yoga, and strength classes for all levels, designed for self-expression, confidence, and the love of sweat.',
  address: {
    line1: 'The Shoppes at Lafayette',
    line2: '75 NJ-15, Lafayette Township, NJ 07848',
    line3: 'Building J',
    mapQuery:
      'The Shoppes at Lafayette, 75 NJ-15, Lafayette Township, NJ 07848',
  },
  phone: '(973) 506-8565',
  phoneTel: '+19735068565',
  emails: {
    vanessa: 'vanessa@rhyzefit.com',
    melissa: 'melissa@rhyzefit.com',
  },
  instagram: {
    handle: '@rhyze.fitness',
    url: 'https://instagram.com/rhyze.fitness',
  },
  hours: [
    {
      days: 'Mon - Fri',
      hours: '7:00 AM - 8:00 PM',
      weekdays: [1, 2, 3, 4, 5],
      openMinute: 420,
      closeMinute: 1200,
    },
    {
      days: 'Sat - Sun',
      hours: '8:00 AM - 2:00 PM',
      weekdays: [0, 6],
      openMinute: 480,
      closeMinute: 840,
    },
  ],
} as const;

export const primaryNav = [
  { label: 'Home', href: '/' },
  { label: 'About', href: '/about' },
  {
    label: 'Classes',
    href: '/classes',
    children: [
      { label: 'Schedule', href: '/schedule' },
      { label: 'Class List', href: '/classes#list' },
    ],
  },
  { label: 'Events', href: '/events' },
  { label: 'Instructors', href: '/instructors' },
  { label: 'Memberships', href: '/memberships' },
  { label: 'Shop', href: '/shop' },
  { label: 'Gift Certificates', href: '/gift-certificates' },
  { label: 'Gallery', href: '/gallery' },
  { label: 'Contact', href: '/contact' },
] as const;

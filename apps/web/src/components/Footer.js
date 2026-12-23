"use client";

import { Mail, Phone, MapPin, Building2, MessageSquare, Linkedin, Youtube, Instagram, Facebook } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';

import { POLICY_CENTER, showPolicyLinks } from '@/lib/intern/policy-routes.mjs';
import { servicePages } from '../data/service-pages';
import { footerLinks } from '../data/navigation';
import { contactInfo } from '../data/contact';
import { Feature, useSiteFeatures } from '@olentra/site-features/react';

const quickLinks = footerLinks.quickLinks;
const XIcon = (props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...props}>
    <path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.64 7.584H.47l8.6-9.835L0 1.154h7.594l5.243 6.932 6.064-6.933ZM17.61 20.644h2.039L6.486 3.24H4.298L17.61 20.644Z" />
  </svg>
);
const socialIcons = {
  YouTube: Youtube,
  LinkedIn: Linkedin,
  X: XIcon,
  Instagram: Instagram,
  Facebook: Facebook,
};

export default function Footer({ registeredOffice, cin }) {
  const { isVisibleHref, features } = useSiteFeatures();
  if (!features.footer) return null;
  return (
    <footer
      data-testid="footer"
      className="text-white border-t border-white/10 bg-[#05070b]"
    >
      <div className="max-w-6xl mx-auto px-6 md:px-12 pt-12 md:pt-16 pb-10 md:pb-14 relative z-10">

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-[1fr_1fr_0.75fr_minmax(17.5rem,1.25fr)] gap-10 md:gap-8 mb-12">
          {/* Brand Column */}
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="relative w-10 h-10 group-hover:scale-110 transition-transform duration-300">
                <Image
                  src="/images/branding/Logo/Olentra-Logo-Without-Background.png"
                  alt="Olentra Logo"
                  fill
                  sizes="40px"
                  className="object-contain"
                />
              </div>
              <h3 className="text-xl font-black uppercase tracking-tighter italic">
                Olentra <span className="text-primary italic">Technologies</span>
              </h3>
            </div>
            <p className="text-xs text-muted-foreground font-medium leading-relaxed max-w-xs">
              Enterprise product engineering and digital growth. Operating remotely from Hyderabad, India.
            </p>
          </div>

          {/* Services Column */}
          <Feature name="footer.services"><div className="space-y-4">
            <h4 className="text-[10px] text-primary font-bold tracking-[0.3em] uppercase">Services</h4>
            <div className="flex flex-col gap-2">
              {servicePages.map((service) => (
                <Link
                  key={service.slug}
                  href={`/services/${service.slug}`}
                  className="text-xs font-bold text-muted-foreground hover:text-foreground transition-colors uppercase tracking-wider flex items-center gap-2 group"
                >
                  <span className="w-0 group-hover:w-2 h-px bg-primary transition-all duration-300" />
                  {service.name}
                </Link>
              ))}
            </div>
          </div></Feature>

          {/* Quick Links Column */}
          <Feature name="footer.links"><div className="space-y-4">
            <h4 className="text-[10px] text-primary font-bold tracking-[0.3em] uppercase">Quick Links</h4>
            <div className="flex flex-col gap-2">
              {quickLinks.filter((link) => isVisibleHref(link.href)).map((link) => (
                <Link
                  key={link.id}
                  href={link.href}
                  className="text-xs font-bold text-muted-foreground hover:text-foreground transition-colors uppercase tracking-wider flex items-center gap-2 group"
                >
                  <span className="w-0 group-hover:w-2 h-px bg-primary transition-all duration-300" />
                  {link.label}
                </Link>
              ))}
            </div>
          </div></Feature>

          {/* Contact Column */}
          <Feature name="footer.contact"><div className="space-y-4">
            <h4 className="text-[10px] text-primary font-bold tracking-[0.3em] uppercase">Contact</h4>
            <div className="space-y-3">
              {contactInfo.phone && (
                <a href={contactInfo.phoneFull} className="flex items-center gap-2 text-xs font-bold text-muted-foreground hover:text-primary transition-colors group">
                  <Phone className="w-3.5 h-3.5 text-primary/50 group-hover:text-primary" />
                  {contactInfo.phone}
                </a>
              )}
              <a href={contactInfo.emailFull} className="flex items-center gap-2 text-xs font-bold text-muted-foreground hover:text-primary transition-colors group">
                <Mail className="w-3.5 h-3.5 text-primary/50 group-hover:text-primary" />
                {contactInfo.email}
              </a>
              <address className="space-y-2 whitespace-nowrap text-[11px] min-[360px]:text-xs font-semibold not-italic text-muted-foreground">
                {contactInfo.addresses.map((addr) => (
                  <p key={addr.label} className="flex items-center gap-2">
                    <MapPin className="w-3.5 h-3.5 shrink-0 text-primary/50" />
                    {addr.value}
                  </p>
                ))}
                {registeredOffice && (
                  <p className="flex items-center gap-2">
                    <Building2 className="w-3.5 h-3.5 shrink-0 text-primary/50" />
                    Registered office: {registeredOffice}
                  </p>
                )}
              </address>

              <div className="pt-2">
                <a
                  href={contactInfo.calendlyUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="group relative inline-flex items-center gap-2.5 px-5 py-2.5 text-[11px] font-black text-white bg-primary uppercase tracking-widest overflow-hidden transition-all hover:scale-105"
                  style={{ clipPath: 'polygon(0 0, 100% 0, 100% calc(100% - 8px), calc(100% - 8px) 100%, 0 100%)' }}
                >
                  <span className="absolute inset-0 bg-white/20 translate-y-full group-hover:translate-y-0 transition-transform duration-300" />
                  <span className="relative flex items-center gap-2">
                    Schedule a Meeting
                    <MessageSquare className="w-2.5 h-2.5" />
                  </span>
                </a>
              </div>

              <div className="pt-3">
                <div className="flex items-center gap-3">
                  {contactInfo.socials.map((social) => {
                    const Icon = socialIcons[social.label];
                    if (!Icon || !social.href) return null;
                    return (
                      <a
                        key={social.label}
                        href={social.href}
                        aria-label={social.label}
                        target={social.href.startsWith('http') ? '_blank' : undefined}
                        rel={social.href.startsWith('http') ? 'noreferrer' : undefined}
                        className="w-8 h-8 rounded-full border border-white/10 bg-white/5 inline-flex items-center justify-center text-white/70 hover:text-white hover:border-primary/50 hover:shadow-[0_0_12px_rgba(37,99,235,0.35)] transition-all"
                      >
                        <Icon className="w-4 h-4" />
                      </a>
                    );
                  })}
                </div>
              </div>
            </div>
          </div></Feature>
        </div>

        {/* Copyright and legal information */}
        <div className="pt-6 pb-6 md:pb-2">
          <div className="grid items-start gap-y-4 border-t border-white/10 pt-5 text-[10px] font-semibold uppercase leading-5 tracking-[0.08em] text-slate-400 lg:grid-cols-2 lg:gap-x-8">
            <div>
              <p>© 2026 Olentra Technologies Private Limited.{' '}<span className="whitespace-nowrap">All rights reserved.</span></p>
              {cin && <p>CIN: {cin}</p>}
            </div>
            <nav aria-label="Legal and policy links" className="flex flex-wrap gap-x-4 gap-y-2 lg:justify-between lg:gap-x-2 lg:tracking-[0.05em] xl:tracking-[0.08em]">
              {[
                ...(showPolicyLinks ? [{ label: 'Policy Center', href: POLICY_CENTER }] : []),
                { label: 'Privacy Policy', href: '/privacy-policy' },
                { label: 'Terms of Service', href: '/terms-of-service' },
                { label: 'Cookie Policy', href: '/cookie-policy' },
                { label: 'Security', href: '/security' },
                { label: 'Accessibility', href: '/accessibility' },
              ].map((item) => (
                <Link
                  key={item.label}
                  href={item.href}
                  className="whitespace-nowrap transition-colors hover:text-white"
                >
                  {item.label}
                </Link>
              ))}
            </nav>
          </div>
        </div>
      </div>
    </footer>
  );
}

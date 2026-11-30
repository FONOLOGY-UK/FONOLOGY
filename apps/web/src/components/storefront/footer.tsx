'use client';

import Link from 'next/link';
import { SOCIALS, LEGAL_LINKS, mapLinkForShop } from '@/lib/site';
import { useShopDetails } from '@/lib/data/hooks';
import { addressLines, addressShort, groupedHours, telHref, mailtoHref } from '@/lib/data/types';
import type { ShopLocation } from '@/lib/data/types';
import {
  LEGAL_COMPANY_NUMBER,
  LEGAL_REGISTERED_IN,
  LEGAL_REGISTERED_OFFICE,
  LEGAL_TRADER_NAME,
} from '@/lib/legal';
import { useSmoothScroll } from './smooth-scroll';
import { FooterAuthLinks } from './account-menu';
import { FonologyMark } from './art';

/**
 * Storefront footer — preserved exactly from the prototype (big FONOLOGY
 * wordmark, VISIT / HOURS / CONTACT columns, socials, back-to-top). Changes
 * per Phase 2: the "Design prototype — not a live store" line is removed (6.1),
 * and legal links are added (6.6).
 */
export function Footer() {
  const { scrollTo } = useSmoothScroll();
  const { data: shop } = useShopDetails();
  const lines = addressLines(shop?.shopAddress ?? null);
  const hours = groupedHours(shop?.openingHours ?? []);
  const shops = shop?.shops ?? [];

  return (
    <footer className="footer" id="footer">
      <div className="footer__grid container">
        <div className="footer__col footer__col--pitch">
          <FonologyMark className="footer__mark" title="Fonology" />
          <p>The phone repair counter your phone hopes it ends up on. Two shops, done properly.</p>
        </div>
        <div className="footer__col">
          <h4>Visit</h4>
          {shops.length > 0 ? (
            shops.map((s) => (
              <p key={s.name} className="footer__shop">
                <strong className="footer__shop-name">{s.name}</strong>
                <br />
                {s.address}
                {s.phone ? (
                  <>
                    <br />
                    <a href={telHref(s.phone)} className="footer__shop-phone" data-cursor>
                      {s.phone}
                    </a>
                  </>
                ) : null}
                {mapLinkForShop(s.code) ? (
                  <>
                    <br />
                    <a
                      href={mapLinkForShop(s.code) ?? '#'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="footer__shop-directions"
                      data-cursor
                      aria-label={`Directions to ${s.name} (opens in a new tab)`}
                    >
                      Directions ↗
                    </a>
                  </>
                ) : null}
              </p>
            ))
          ) : (
            <p>
              {lines.map((line, i) => (
                <span key={i}>
                  {line}
                  <br />
                </span>
              ))}
            </p>
          )}
        </div>
        <div className="footer__col">
          <h4>Hours</h4>
          <FooterHours shops={shops} fallback={hours} />
        </div>
        <div className="footer__col">
          <h4>Contact</h4>
          <p>
            <a href={telHref(shop?.shopPhone ?? null)} data-cursor>
              {shop?.shopPhone ?? ''}
            </a>
            <br />
            <a href={mailtoHref(shop?.shopEmail ?? null)} data-cursor>
              {shop?.shopEmail ?? ''}
            </a>
          </p>
          <div className="footer__socials">
            {SOCIALS.map((s) => (
              <a
                key={s.label}
                href={s.href}
                target="_blank"
                rel="noopener noreferrer"
                data-cursor
                aria-label={`${s.label} (opens in a new tab)`}
              >
                {s.label}
              </a>
            ))}
          </div>
        </div>
      </div>
      <div className="footer__wordmark" aria-hidden="true">
        {'FONOLOGY'.split('').map((c, i) => (
          <span key={i}>{c}</span>
        ))}
      </div>
      <LegalLinks />
      <CompanyLine />
      <div className="footer__meta container">
        <span>© 2026 {LEGAL_TRADER_NAME}</span>
        <span>{shop?.shopEmail?.split('@')[1] ?? ''}</span>
        <FooterAuthLinks />
        <button className="footer__top" onClick={() => scrollTo(0)} data-cursor>
          Back to top ↑
        </button>
      </div>
    </footer>
  );
}

/**
 * The footer's Hours column.
 *
 * Until the second shop opened this was one block of hours — the hub's — under a single "Hours"
 * heading, while the Visit column beside it already listed both shops. A customer reading it would
 * take the hub's hours for Erskine's, which are not the same, and turn up to a shut door.
 *
 * So: each shop's own hours under its own name, unless every shop keeps the same week, in which
 * case the names would be noise and one unlabelled block is clearer. A shop with no hours set says
 * so rather than silently showing nothing — an empty gap under a shop name reads as "closed".
 */
function FooterHours({
  shops,
  fallback,
}: {
  shops: ShopLocation[];
  fallback: { days: string; time: string }[];
}) {
  // No per-shop list (the API was unreachable, or a one-shop setup): the old single block.
  if (shops.length === 0) return <HoursLines hours={fallback} />;

  const weeks = shops.map((s) => JSON.stringify(groupedHours(s.openingHours)));
  const allTheSame = weeks.every((w) => w === weeks[0]);
  if (allTheSame) return <HoursLines hours={groupedHours(shops[0]!.openingHours)} />;

  return (
    <>
      {shops.map((s) => (
        <p key={s.name} className="footer__shop">
          <strong className="footer__shop-name">{s.name}</strong>
          <br />
          {groupedHours(s.openingHours).length === 0 ? (
            'Ring for opening hours'
          ) : (
            <>
              {groupedHours(s.openingHours).map((h) => (
                <span key={h.days}>
                  {h.days} — {h.time}
                  <br />
                </span>
              ))}
            </>
          )}
        </p>
      ))}
    </>
  );
}

function HoursLines({ hours }: { hours: { days: string; time: string }[] }) {
  return (
    <p>
      {hours.map((h) => (
        <span key={h.days}>
          {h.days} — {h.time}
          <br />
        </span>
      ))}
    </p>
  );
}

/**
 * Slim footer — used by the repair flow (from repair.html). "Design prototype"
 * line removed (6.1); legal links added (6.6).
 */
export function SlimFooter() {
  const { data: shop } = useShopDetails();
  return (
    <footer className="footer footer--slim">
      <LegalLinks />
      <CompanyLine />
      <div className="footer__meta container">
        <span>© 2026 {LEGAL_TRADER_NAME}</span>
        <span>
          <a href={telHref(shop?.shopPhone ?? null)} data-cursor>
            {shop?.shopPhone ?? ''}
          </a>
        </span>
        {(shop?.shops ?? []).length > 0 ? (
          (shop?.shops ?? []).map((s) => (
            <span key={s.name}>
              {s.name}: {addressShort(s.address)}
            </span>
          ))
        ) : (
          <span>{addressShort(shop?.shopAddress ?? null)}</span>
        )}
        <FooterAuthLinks />
      </div>
    </footer>
  );
}

/**
 * Every legal and policy page, in one labelled block — the footer used to link only three. They open in
 * a new tab (the owner's call) so a customer reading terms mid-checkout or mid-booking keeps their place.
 */
function LegalLinks() {
  return (
    <nav className="footer__legal container" aria-label="Legal and policies">
      <ul>
        {LEGAL_LINKS.map((l) => (
          <li key={l.href}>
            <Link href={l.href} target="_blank" rel="noopener" data-cursor>
              {l.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/**
 * The company disclosures a UK online trader has to show: registered name, number, registered
 * office and where registered.
 */
function CompanyLine() {
  return (
    <p className="footer__company container">
      {LEGAL_TRADER_NAME}, trading as Fonology, registered in {LEGAL_REGISTERED_IN}, company number{' '}
      {LEGAL_COMPANY_NUMBER}. Registered office: {LEGAL_REGISTERED_OFFICE}.
    </p>
  );
}

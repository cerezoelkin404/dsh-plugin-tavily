/**
 * Tavily plugin card, browser half — one card registered into the Plugins
 * page's `plugins.item` slot while the Host serves the `web-search-tavily`
 * namespace the provider registers.
 *
 * The key is the one control that does not live in the section: the card
 * learns only whether one is configured and writes it through the credentials
 * domain, addressed by the reference the section names.
 */

// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: declares the ctx.slots renderer service the page registers into.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: the settings domain's ctx.configForms Context merge. Cross-plugin
// collaboration goes through the service, never a value import (client bundle
// purity gate).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: declares the `plugins.item` slot this card registers into, and the
// Plugins page that owns it.
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
// Type-only: the ctx.remote Context merge and the forwarded-event key face.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { Context } from '@deepseek-ai/cordis'
import { TavilyCard } from './TavilyCard.tsx'

import {
  TAVILY_NS, TavilyCardController, type CredentialContext, type TavilySettings,
} from './tavily-card-controller.ts'
import { en, zh } from './locales.ts'
import { injectCardStyles } from './styles.ts'

/** Dictionary namespace owned by this plugin's card. */
const NS = 'settings.plugins.tavily'

/** List-slot cell identity the Plugins page reads. */
const CARD_ID = 'web-search-tavily'

/** List-side display order: one card past the official web-search card (40). */
const CARD_ORDER = 41

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'remote', 'remote.credentials', 'configForms']

/**
 * Mount the Tavily plugin card into the Plugins page.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: Context): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'web-search-tavily: card dictionaries')
  ctx.effect(() => injectCardStyles(), 'web-search-tavily: card styles')

  const card = new TavilyCardController(
    ctx.configForms.get<TavilySettings>(TAVILY_NS),
    ctx as unknown as CredentialContext,
  )
  ctx.effect(() => () => { card.dispose() }, 'web-search-tavily: card subscriptions')

  // The credential a card reports is not part of any settings section, so its
  // form publishes nothing when one is written. This is the only signal that a
  // key written on another surface reached the Host.
  ctx.effect(
    () => ctx.remote.$on('credentials/reference-updated', (ref: string) => { card.refreshCredential(ref) }),
    'web-search-tavily: credential invalidations',
  )

  // The page belongs to the provider's own namespace: `whileServed` registers
  // it once the Host serves `web-search-tavily` and withdraws it when none
  // does, so a deployment without this plugin's host half shows no trace of it.
  ctx.effect(
    () =>
      ctx.configForms.whileServed([TAVILY_NS], () =>
        ctx.slots.inject('plugins.item', () =>
          ctx.slots.register(
            {
              name: 'plugins.item',
              id: CARD_ID,
              order: CARD_ORDER,
              label: () => t('tavilyTitle'),
              locale: NS,
              inject: () => card.inject(),
            },
            TavilyCard,
          ))),
    'web-search-tavily: settings page',
  )
}

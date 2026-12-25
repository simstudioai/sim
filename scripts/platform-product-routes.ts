/**
 * Where the Platform's product routes live, relative to `apps/sim`, for the checks that govern them
 * (`check:platform-design`, `check:boundaries`, `check:platform-css`, `check:tool-registry-boundary`).
 * The main app serves them from their own route group, with the organization pages under
 * `o/[organizationId]/`.
 */
export const PRODUCT_ROUTES = 'app/(product)/'
/**
 * Deployed chats, served from a root of their own because a visitor may have no account: every page
 * under {@link PRODUCT_ROUTES} asks for one. They compose the product's chat and load its styles.
 */
export const DEPLOYED_CHAT_ROUTES = 'app/(deployed-chat)/'
/** The organization pages inside {@link PRODUCT_ROUTES}; workspace pages sit at its `workspace/`. */
export const ORGANIZATION_ROUTES = `${PRODUCT_ROUTES}o/[organizationId]/`

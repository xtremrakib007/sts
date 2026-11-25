# SAIRAH TRADING — Master Product Requirements Document
**Version:** 1.0 (Planning baseline)  
**Date:** 25 November 2026  
**Status:** Proposed; validate against current production code and workflows before implementation.

## 1. Purpose and scope
Create one coordinated improvement backlog for the SAIRAH TRADING digital operations: STS ERP, STS Sales App, ST Freshmart customer website, and WhatsApp Business workflows. This document consolidates previously discussed requirements and recommendations. It is not a claim that every gap has already been confirmed by code audit.

## 2. Product principles
- Preserve existing customer, product, outlet, order and identity records; avoid duplicate master data and duplicate registration flows.
- Security and data integrity take priority over visual changes.
- Do not loosen Firestore rules or grant broad client access to solve empty screens. Diagnose initialization, environment, auth claims, query paths, indexes, rules and server responses.
- Prefer shared APIs and explicit ownership boundaries between ERP, sales app and website.
- Every important action must be auditable; failures must be visible and recoverable.
- Mobile-first, responsive, accessible UI with consistent terminology and role-aware navigation.
- Ship in small, testable releases with rollback plans.

## 3. Users and roles
Roles to validate against the live implementation: superadmin, admin, finance, operations, warehouse/inventory, sales manager, salesman, delivery/driver, support and customer. Enforce least privilege on the server and in database rules; hiding a button is not authorization.

## 4. Shared platform requirements
### 4.1 Identity and access
- Centralize role/permission definitions and document a role-permission matrix.
- Enforce server-side authorization for every read/write and sensitive export.
- Secure sessions, revoke compromised sessions, rate-limit authentication and privileged actions.
- Require stronger verification for high-risk operations; never expose secrets or raw provider credentials to clients.
- Add periodic access review and audit of privileged accounts.

### 4.2 Data and integration
- Define canonical IDs and ownership for customers, products, outlets, orders, invoices and deliveries.
- Keep STS Sales App as the source of existing customer records used by ST Freshmart; website signup, if offered, must reconcile to an existing customer or enter a controlled matching workflow, not create a duplicate customer.
- Use validated API contracts, idempotency keys for order/payment mutations, pagination and bounded queries.
- Add schema/version migration discipline, backups, restore drills and data-retention rules.
- Real-time updates must handle reconnects, duplicate events, stale data and permission changes.

### 4.3 Reliability and observability
- Structured logs with correlation IDs; redact personal data and credentials.
- Monitor API errors, database latency, sync lag, failed jobs, notification delivery and client crashes.
- Provide health checks and actionable admin diagnostics without exposing sensitive internals.
- Define alert thresholds, incident ownership, recovery procedures and service objectives.

## 5. STS ERP requirements
### 5.1 Data access and correctness
- Investigate the reported empty lists (users, products, outlets, orders) and prior Firebase initialization symptoms before UI refactoring.
- Verify Firebase project/environment selection, initialization order, auth state, claims, Firestore rules, collection paths, indexes, query filters and function/API responses.
- Show distinct loading, empty, permission-denied, offline and error states; provide safe retry and diagnostic correlation ID.
- Never silently convert authorization or network failures into empty arrays.

### 5.2 Operations and reporting
- Salesman-wise and day-wise order dashboard with date range, outlet/customer, order status, totals and drill-through to source orders.
- Delivery topsheet covering all orders scheduled for delivery, grouped by route/driver/date with quantities, customer details, delivery status and print/export.
- Filters and exports must apply the same permission scope as on-screen data.
- Inventory views: stock on hand, movements, adjustments, low-stock alerts and traceable stock counts.
- Finance views: receivables, payment allocation, outstanding balances and reconciliation, subject to finance permissions.
- Audit log for sensitive changes: actor, timestamp, entity, before/after values, reason and correlation ID; append-only for ordinary users.
- Reliable export jobs with progress, expiry, permission checks and audit trail.

### 5.3 UX and workflow
- Consistent navigation, responsive tables/cards, searchable lists, saved filters and clear status labels.
- Fix customer portal popup close/dismiss behavior, including Escape key, backdrop behavior where appropriate, focus management and mobile close control.
- Confirm destructive actions and show success/failure feedback.
- Role-specific dashboards without hiding customer-facing features from authorized roles.

## 6. STS Sales App requirements
- Make order creation fast and resilient: customer lookup, product search, pricing/availability visibility, cart validation and clear order confirmation.
- Display order lifecycle and delivery/payment status with timestamps.
- Prevent duplicate submissions with idempotency and explicit pending/success/failure states.
- Support poor connectivity safely: queued drafts or explicitly scoped offline operations, conflict handling and visible sync status. Do not claim an order is submitted until server confirmation.
- Validate price, discount, quantity and credit rules on the server; clients cannot set authoritative totals.
- Provide accessible controls, fast search, clear error recovery and app update compatibility.
- Protect local cached data and clear sensitive data on logout/session revocation.

## 7. ST Freshmart website requirements
- Use existing STS customer identity and customer records as the primary account source.
- If signup is offered, match/verify against existing customer records; route unmatched records to controlled review and prevent duplicate accounts.
- Customer portal: product catalogue, customer-specific price/availability where authorized, cart, order placement, order history and delivery status.
- Keep website order creation and ERP order visibility consistent through documented APIs and idempotent events.
- Professional responsive storefront with clear categories, search, product detail, stock/availability messaging and accessible checkout.
- Secure sessions, CSRF/XSS protections as applicable, server-side validation, abuse controls and safe file upload handling.
- Provide privacy notice, support/contact route and understandable error states.

## 8. WhatsApp Business requirements
- Prefer the official WhatsApp Business Platform/API for production automation; verify provider, account ownership, templates, pricing and opt-in requirements before integration.
- Use approved templates for order confirmation, dispatch/delivery updates, payment reminders and service notices where required.
- Capture consent and opt-out; respect messaging windows and template policy.
- Keep message sending asynchronous with retries, deduplication, delivery status webhooks and dead-letter handling.
- Never send passwords, PINs, full payment credentials or unnecessary personal data.
- Store message event IDs, template/version, recipient reference, consent evidence and delivery outcome in an access-controlled audit trail.
- Human support handoff must preserve conversation context while restricting staff access by role.

## 9. Security and privacy acceptance requirements
- Threat-model authentication, authorization, customer data, pricing, order mutation, exports, webhooks and admin actions.
- Firestore/API rules tested for allow and deny cases, including cross-customer and cross-outlet access.
- Validate all input server-side; apply least privilege, rate limits, secure headers, dependency scanning and secret management.
- Verify webhook signatures, timestamp/replay protection and idempotency.
- Encrypt transport; use managed encryption at rest; define retention and deletion procedures.
- No production secrets, customer data or access tokens in source control, logs or client bundles.
- Security regression tests run before release; critical/high findings block release.

## 10. UI/UX quality bar
- Shared design tokens, typography, spacing, color, icon and component patterns.
- Responsive layouts for desktop, tablet and mobile; keyboard navigation and visible focus.
- WCAG 2.2 AA as the target for contrast, labels, focus, semantics and error identification.
- Consistent loading, empty, offline, permission, error and success states.
- Usability testing with actual sales, warehouse, finance and delivery tasks before broad rollout.

## 11. Priority roadmap
**P0 — Protect data and restore trust**
1. Audit Firebase initialization, environment and data-access path for ERP empty lists.
2. Verify role claims/rules and add regression tests; do not weaken rules as a workaround.
3. Instrument errors and distinguish empty data from failed/denied queries.
4. Confirm backup/restore and production configuration.

**P1 — Operational visibility**
1. Salesman/day-wise orders report.
2. Delivery topsheet for all scheduled deliveries.
3. Repair audit logs and reliable exports.
4. Fix popup close behavior and core responsive UX.

**P2 — Sales and customer experience**
1. Sales App order lifecycle, duplicate-submit protection and sync visibility.
2. Freshmart catalogue/checkout/order tracking integrated with existing STS customers.
3. Customer signup matching/review only if business confirms signup is needed.

**P3 — Automation and optimization**
1. Official WhatsApp integration, opt-in and message templates.
2. Inventory/finance workflow enhancements.
3. Advanced analytics and saved operational views.

## 12. Definition of done
A feature is done only when: requirements and permissions are documented; UI states are complete; server-side validation exists; audit behavior is defined; tests cover success, failure, unauthorized and edge cases; monitoring is in place; documentation and rollback steps are updated; and a business user has accepted the workflow.

## 13. Required discovery before implementation
- Map actual routes, screens, collections, functions/APIs, roles and deployment environments in each repository.
- Compare current behavior with this PRD and label each item Implemented, Partial, Missing, Broken or Needs business decision.
- Confirm business rules for pricing, credit, stock reservation, order cancellation, delivery assignment, payment allocation and customer signup.
- Confirm WhatsApp provider/account and customer consent process.
- Produce a gap report with evidence (file paths, API/rule references, tests) before changing production code.

## 14. Risks and dependencies
- Incorrect Firebase environment/rules can cause data exposure or empty views.
- Duplicate customer/order records can arise from parallel website and app flows.
- Real-time and offline behavior can create stale or duplicated transactions without idempotency.
- WhatsApp policy, template approval, consent and provider fees may constrain automation.
- Reports depend on consistent timestamps, order status definitions and delivery assignment data.

## 15. Change control
Maintain this PRD as the source of planned scope. Record each change with date, rationale, owner, priority and acceptance criteria. Do not treat recommendations as approved scope until business rules and current implementation are reviewed.

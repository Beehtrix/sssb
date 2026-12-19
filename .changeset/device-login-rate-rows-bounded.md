---
'@sssb/kit': patch
---

### The device login's rate rows stay bounded for one holder of an IPv6 /48, and the login sweep keeps up with a burst

**Kind.** none

**Action.** none

**What changed.** A device-login request now reads its IPv6 /48's count before it counts its /64, and the /48 counts only the requests the /64 let through: a request the /48 is full for writes no row for its /64, and one /64 uses at most its own 30 a minute of the /48's 120, never locking its neighbours out; and polls of codes that name no request are counted per IPv4 address or IPv6 /48 (120 a minute), never per /64. Before, one holder of a /48 rotating its /64s added a `device_login_rates` row per request, faster than the tick's login sweep deleted them. The sweep now gives a tenant whose batch came back full further batches in the same tick, after every tenant's first, while its window allows, so the scheduled tick's `maxLoginSweep` bounds the batches it starts, a tenant's further ones included, rather than the tenants.

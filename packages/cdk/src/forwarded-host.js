// @ts-check
/**
 * The viewer-request CloudFront Function on every behavior that reaches the server (CloudFront Functions' JS 2.0
 * runtime: one `handler` and no modules, so it is kept as source). CloudFront must send the Function URL its own
 * `Host`, to sign the request, so the viewer's host reaches the app only as `x-forwarded-host`: Next fills that header
 * only when it is absent (next/dist/server/base-server.js), and Clerk's request URL, Next's server-action origin check
 * and next-intl's domain redirects read it (Next's own `request.url` names the server's own address, `localhost` and
 * its port, either way). A viewer could otherwise set it, and `x-forwarded-port` (next-intl's domain redirects read
 * that too), to anything. So both are set here from the request CloudFront received, overwriting what the viewer sent:
 * the `Host` it routed by (lowercased, any port and a fully-qualified name's trailing dot dropped), and 443, the only port a viewer reaches the app on once every
 * behavior redirects HTTP to HTTPS. A viewer's RFC 7239 `Forwarded` is dropped, never being CloudFront's. `X-Forwarded-Proto` is CloudFront's: functions
 * may not touch it, and it removes a viewer's (CloudFront's guide, "Request and response behavior for custom
 * origins").
 * The function also writes `x-sssb-viewer-address`, over any a viewer sent: the address CloudFront took from the
 * connection (`event.viewer.ip`), an address no viewer can have written, unlike the first `X-Forwarded-For` entry. It is
 * the header `@sssb/kit`'s `clientAddress` reads (the server is told to believe it by `SSSB_EDGE=cloudfront`,
 * ./sssb-app.js), and it never reads `X-Forwarded-For`.
 *
 * `serviceTokenFromBearer` (`SssbApp`'s option of that name, safeinsights/sssb#611) adds one thing, for a machine
 * caller that can send its token only as `Authorization: Bearer`. CloudFront replaces that header with its own signature
 * when it sends the request on, which is after this function, so here is the one place the token can still be read: it
 * is copied into `x-sssb-service-token`, the header `@sssb/kit`'s `verifyServiceCaller` reads. A caller that sent that
 * header keeps it, and one that sent two `Authorization` headers gets no copy, since nothing says which it meant. On
 * every path, on purpose: any caller may send that header to any path, so the copy gives nobody anything, and only the
 * service routes read it. Without the option the source is, byte for byte, what it was before there was one.
 * @param {{ serviceTokenFromBearer?: boolean }} [options]
 */
export const forwardedHostSource = ({ serviceTokenFromBearer = false } = {}) => `function handler(event) {
    var request = event.request;
    var headers = request.headers;
    delete headers['forwarded'];
    var host = headers.host ? headers.host.value.toLowerCase().replace(/:[0-9]*$/, '').replace(/\\.$/, '') : '';
    if (host) {
        headers['x-forwarded-host'] = { value: host };
    } else {
        delete headers['x-forwarded-host'];
    }
    headers['x-forwarded-port'] = { value: '443' };
    if (event.viewer && event.viewer.ip) {
        headers['x-sssb-viewer-address'] = { value: event.viewer.ip };
    } else {
        delete headers['x-sssb-viewer-address'];
    }
${serviceTokenFromBearer ? BEARER_TO_SERVICE_TOKEN : ''}    return request;
}
`

const BEARER_TO_SERVICE_TOKEN = `    var sent = headers.authorization;
    if (sent && !headers['x-sssb-service-token'] && !(sent.multiValue && sent.multiValue.length > 1)) {
        if (sent.value.slice(0, 7).toLowerCase() === 'bearer ' && sent.value.length > 7) {
            headers['x-sssb-service-token'] = { value: sent.value.slice(7) };
        }
    }
`

/** The function as it is deployed without any option. */
export const FORWARDED_HOST_SOURCE = forwardedHostSource()

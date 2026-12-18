// @ts-check
import * as cdk from 'aws-cdk-lib'

const { aws_cloudfront } = cdk

/** A host name CloudFront takes as an alternate domain name: labels of letters, digits and dashes, or a leading `*.`. */
const HOST_NAME = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/i

/** A WAF web ACL CloudFront can use: WAFv2, global scope, which lives in us-east-1. */
const GLOBAL_WEB_ACL_ARN = /^arn:aws[a-z-]*:wafv2:us-east-1:\d{12}:global\/webacl\/[^/]+\/[^/]+$/

/**
 * The region an ACM certificate lives in, read from its ARN, or, when the ARN is a token, from its stack where the
 * certificate is made in that stack (a `Certificate`, whose resource is its own): `undefined` when neither says. An
 * imported certificate's token ARN (a parameter, an SSM value) says nothing of its region, whatever its stack's.
 * @param {cdk.aws_certificatemanager.ICertificate} certificate
 */
function certificateRegion(certificate) {
    const arn = certificate.certificateArn
    if (!cdk.Token.isUnresolved(arn)) return arn.split(':')[3]
    if (!(certificate.node?.defaultChild instanceof cdk.aws_certificatemanager.CfnCertificate)) return undefined
    const region = cdk.Stack.of(certificate).region
    return cdk.Token.isUnresolved(region) ? undefined : region
}

/**
 * The distribution's own domain and web ACL, from `domain` and `webAclArn`, as `Distribution` props: none when left
 * out, so the distribution is served on its `*.cloudfront.net` name with CloudFront's certificate, as before.
 *
 * With a domain, viewers must speak TLS 1.2 or later, by SNI (safeinsights/sssb#169): CloudFront's default certificate
 * cannot raise its minimum from TLSv1, a certificate of the adopter's own can. The certificate must be ACM's in
 * us-east-1, CloudFront's only region for it: one known to be elsewhere is refused here, before a deploy fails on it.
 * DNS for the names is the adopter's (an alias record to `distribution.distributionDomainName`).
 * @param {{ domain?: import('./index.d.ts').SssbAppProps['domain'], webAclArn?: string | undefined }} props
 * @returns {Partial<cdk.aws_cloudfront.DistributionProps>}
 */
export function distributionOptions({ domain, webAclArn }) {
    /** @type {Partial<cdk.aws_cloudfront.DistributionProps>} */
    const options = {}
    if (domain != null) {
        const given = /** @type {{ names?: unknown, certificate?: { certificateArn?: unknown } }} */ (domain)
        const names = given.names
        if (
            !Array.isArray(names) ||
            names.length === 0 ||
            !names.every((name) => typeof name === 'string' && HOST_NAME.test(name))
        ) {
            throw new Error(
                `SssbApp: domain.names must be one or more host names, such as app.example.com (got ${JSON.stringify(names)})`,
            )
        }
        if (typeof given.certificate?.certificateArn !== 'string') {
            throw new Error('SssbApp: domain.certificate must be an ACM certificate')
        }
        const certificate = /** @type {cdk.aws_certificatemanager.ICertificate} */ (given.certificate)
        const region = certificateRegion(certificate)
        if (region !== undefined && region !== 'us-east-1') {
            throw new Error(
                `SssbApp: domain.certificate is in ${region}; CloudFront takes a certificate from us-east-1 only`,
            )
        }
        Object.assign(options, {
            domainNames: [...names],
            certificate,
            minimumProtocolVersion: aws_cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
            sslSupportMethod: aws_cloudfront.SSLMethod.SNI,
        })
    }
    if (webAclArn != null) {
        if (
            typeof webAclArn !== 'string' ||
            (!cdk.Token.isUnresolved(webAclArn) && !GLOBAL_WEB_ACL_ARN.test(webAclArn))
        ) {
            throw new Error(
                'SssbApp: webAclArn must be the ARN of a WAFv2 web ACL of CloudFront scope ' +
                    `(arn:aws:wafv2:us-east-1:<account>:global/webacl/<name>/<id>; got ${JSON.stringify(webAclArn)})`,
            )
        }
        Object.assign(options, { webAclId: webAclArn })
    }
    return options
}

/**
 * The server's code when the stack ships it (`serverCode`, ADR-0001's addendum of 2026-12-18): a Lambda `Code`, with the
 * static files' sources to copy into the assets bucket. Left out, `undefined`: the server deploys the placeholder,
 * under its fixed key, and the deploy pipeline ships the code with `update-function-code` (docs/runbooks/deploy.md).
 * @param {import('./index.d.ts').SssbAppProps['serverCode']} serverCode
 * @returns {{ code: cdk.aws_lambda.Code, staticAssets?: readonly cdk.aws_s3_deployment.ISource[] } | undefined}
 */
export function serverCodeOf(serverCode) {
    if (serverCode == null) return undefined
    const given = /** @type {{ code?: { bind?: unknown }, staticAssets?: unknown }} */ (serverCode)
    if (typeof given.code?.bind !== 'function') {
        throw new Error('SssbApp: serverCode.code must be a Lambda code (aws_lambda.Code.fromAsset, fromBucket, …)')
    }
    const assets = given.staticAssets
    if (
        assets !== undefined &&
        (!Array.isArray(assets) ||
            assets.length === 0 ||
            !assets.every((source) => typeof (/** @type {{ bind?: unknown }} */ (source)?.bind) === 'function'))
    ) {
        throw new Error(
            'SssbApp: serverCode.staticAssets must be one or more deployment sources (aws_s3_deployment.Source.asset, …)',
        )
    }
    return /** @type {{ code: cdk.aws_lambda.Code, staticAssets?: readonly cdk.aws_s3_deployment.ISource[] }} */ (given)
}

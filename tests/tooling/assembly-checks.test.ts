import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
    dataApiShapeProblems,
    failClosedEnvironmentProblems,
    lambdaBundles,
    lambdaFunction,
    migratorBundleProblems,
    secretGrantProblems,
    type Resources,
} from '@sssb/tools/assembly-checks'
import { makeTestTmpDir } from '../support/tmp-dir'

const BASIC = 'arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole'
const ref = (id: string) => ({ Ref: id })

type Statement = Record<string, unknown>

/** A Data API template: cluster, its secret and attachment, a role with the given statements, a locked group. */
function template(
    statements: Statement[],
    extra: Resources = {},
    managed: unknown[] = [{ 'Fn::Join': ['', ['arn:', BASIC]] }],
): Resources {
    return {
        Cluster: { Type: 'AWS::RDS::DBCluster', Properties: { VpcSecurityGroupIds: [ref('DbSg')] } },
        DbSg: { Type: 'AWS::EC2::SecurityGroup', Properties: {} },
        Secret: { Type: 'AWS::SecretsManager::Secret' },
        Attach: {
            Type: 'AWS::SecretsManager::SecretTargetAttachment',
            Properties: { TargetId: ref('Cluster'), SecretId: ref('Secret') },
        },
        Role: { Type: 'AWS::IAM::Role', Properties: { ManagedPolicyArns: managed } },
        Policy: { Type: 'AWS::IAM::Policy', Properties: { PolicyDocument: { Statement: statements } } },
        ...extra,
    }
}

const goodStatements: Statement[] = [
    { Effect: 'Allow', Action: 'rds-data:ExecuteStatement', Resource: ref('Cluster') },
    { Effect: 'Allow', Action: 'secretsmanager:GetSecretValue', Resource: ref('Secret') },
]

describe('dataApiShapeProblems', () => {
    it('passes a well-formed Data API template', () => {
        expect(dataApiShapeProblems(template(goodStatements))).toEqual([])
    })

    it('throws when there is no cluster', () => {
        expect(() => dataApiShapeProblems({})).toThrow(/DBCluster/)
    })

    it.each([
        ['a wildcard resource', { Effect: 'Allow', Action: 'rds-data:*', Resource: '*' }],
        ['a wildcard action pattern', { Effect: 'Allow', Action: 'rds*:Execute*', Resource: '*' }],
        ['a NotAction grant', { Effect: 'Allow', NotAction: 'iam:*', Resource: '*' }],
        ['another resource', { Effect: 'Allow', Action: 'rds-data:ExecuteStatement', Resource: ref('Other') }],
    ])('fails %s', (_, statement) => {
        const problems = dataApiShapeProblems(template([...goodStatements, statement]))
        expect(problems).toContain('every rds-data grant is scoped to this cluster alone')
    })

    it('fails when no role is granted ExecuteStatement', () => {
        const problems = dataApiShapeProblems(template([goodStatements[1]!]))
        expect(problems).toContain('a role is granted rds-data:ExecuteStatement')
    })

    it('fails an ingress rule on the database group, as its own resource', () => {
        const t = template(goodStatements, {
            In: { Type: 'AWS::EC2::SecurityGroupIngress', Properties: { GroupId: ref('DbSg') } },
        })
        expect(dataApiShapeProblems(t)).toContain('the database security group admits no inbound traffic')
    })

    it('fails an ingress rule inline on the database group', () => {
        const t = template(goodStatements, {
            DbSg: { Type: 'AWS::EC2::SecurityGroup', Properties: { SecurityGroupIngress: [{ IpProtocol: 'tcp' }] } },
        })
        expect(dataApiShapeProblems(t)).toContain('the database security group admits no inbound traffic')
    })

    it('ignores ingress on some other group', () => {
        const t = template(goodStatements, {
            In: { Type: 'AWS::EC2::SecurityGroupIngress', Properties: { GroupId: ref('Elsewhere') } },
        })
        expect(dataApiShapeProblems(t)).toEqual([])
    })

    it('includes the Secrets Manager checks', () => {
        const t = template([
            goodStatements[0]!,
            { Effect: 'Allow', Action: 'secretsmanager:*', Resource: ref('Other') },
        ])
        expect(dataApiShapeProblems(t)).toContain(
            'every Secrets Manager grant names the cluster’s own secret, or reads the erasure log’s key, alone',
        )
    })
})

// A grant can sit in any IAM resource that carries a policy, not only the AWS::IAM::Policy SSSB's construct emits: an
// adopter's CfnRolePolicy, or a user or a group beside the app's stack, is the wider grant the check exists to catch.
describe('a grant carried by another IAM resource type', () => {
    const doc = (statement: Statement) => ({ Statement: [statement] })
    const carriers = (statement: Statement): [string, Resources][] => [
        [
            'a RolePolicy',
            {
                Bad: {
                    Type: 'AWS::IAM::RolePolicy',
                    Properties: { RoleName: 'r', PolicyName: 'p', PolicyDocument: doc(statement) },
                },
            },
        ],
        [
            'a UserPolicy',
            {
                Bad: {
                    Type: 'AWS::IAM::UserPolicy',
                    Properties: { UserName: 'u', PolicyName: 'p', PolicyDocument: doc(statement) },
                },
            },
        ],
        [
            'a GroupPolicy',
            {
                Bad: {
                    Type: 'AWS::IAM::GroupPolicy',
                    Properties: { GroupName: 'g', PolicyName: 'p', PolicyDocument: doc(statement) },
                },
            },
        ],
        [
            'a User inline policy',
            {
                Bad: {
                    Type: 'AWS::IAM::User',
                    Properties: { Policies: [{ PolicyName: 'p', PolicyDocument: doc(statement) }] },
                },
            },
        ],
        [
            'a Group inline policy',
            {
                Bad: {
                    Type: 'AWS::IAM::Group',
                    Properties: { Policies: [{ PolicyName: 'p', PolicyDocument: doc(statement) }] },
                },
            },
        ],
    ]

    it.each(carriers({ Effect: 'Allow', Action: 'secretsmanager:*', Resource: '*' }))(
        'is read in %s, for Secrets Manager',
        (_, extra) => {
            expect(secretGrantProblems(template(goodStatements, extra))).toEqual([
                'every Secrets Manager grant names the cluster’s own secret, or reads the erasure log’s key, alone',
            ])
        },
    )

    it.each(carriers({ Effect: 'Allow', Action: 'rds-data:*', Resource: '*' }))(
        'is read in %s, for the Data API',
        (_, extra) => {
            expect(dataApiShapeProblems(template(goodStatements, extra))).toEqual([
                'every rds-data grant is scoped to this cluster alone',
            ])
        },
    )

    it.each(['AWS::IAM::User', 'AWS::IAM::Group'])('a %s attaching an AWS-managed policy is unreadable', (type) => {
        const t = template(goodStatements, {
            Bad: { Type: type, Properties: { ManagedPolicyArns: ['arn:aws:iam::aws:policy/AdministratorAccess'] } },
        })
        expect(secretGrantProblems(t)).toEqual([
            'no role, user or group attaches an AWS-managed policy the check cannot read: Bad: "arn:aws:iam::aws:policy/AdministratorAccess"',
        ])
    })

    it('fails closed on an IAM type it does not read', () => {
        const t = template(goodStatements, { Odd: { Type: 'AWS::IAM::SomethingNew', Properties: {} } })
        expect(secretGrantProblems(t)).toEqual([
            'no IAM resource is of a type this check does not read: Odd (AWS::IAM::SomethingNew)',
        ])
    })

    it.each([
        'AWS::IAM::InstanceProfile',
        'AWS::IAM::OIDCProvider',
        'AWS::IAM::SAMLProvider',
        'AWS::IAM::ServiceLinkedRole',
        'AWS::IAM::ServerCertificate',
        'AWS::IAM::VirtualMFADevice',
        'AWS::IAM::AccessKey',
        'AWS::IAM::UserToGroupAddition',
    ])('lets %s through: it grants nothing', (type) => {
        expect(dataApiShapeProblems(template(goodStatements, { Quiet: { Type: type, Properties: {} } }))).toEqual([])
    })

    it('reads a ? in a granted resource as the wildcard IAM reads it', () => {
        // the secret's own ARN with a `?` after it matches a secret named one character longer
        const widened = { 'Fn::Join': ['', [ref('Secret'), '?']] }
        const statement = { Effect: 'Allow', Action: 'secretsmanager:GetSecretValue', Resource: widened }
        expect(secretGrantProblems(template([goodStatements[0]!, statement]))).toEqual([
            'every Secrets Manager grant names the cluster’s own secret, or reads the erasure log’s key, alone',
        ])
    })
})

// A resource policy on the secret grants with no IAM resource at all: `Principal: "*"` with GetSecretValue is the
// database's credentials for anyone. Only the roles the stack's own functions run as may be named there.
describe("a resource policy on the cluster's secret", () => {
    const PROBLEM =
        'no resource policy on the cluster’s secret lets in any principal but the stack’s own functions’ roles: Open'
    const fn: Resources = {
        Server: { Type: 'AWS::Lambda::Function', Properties: { Role: { 'Fn::GetAtt': ['Role', 'Arn'] } } },
        Stray: { Type: 'AWS::IAM::Role', Properties: {} },
        Other: { Type: 'AWS::SecretsManager::Secret' },
    }
    const open = (principal: Record<string, unknown>, secret: unknown = ref('Secret'), effect = 'Allow') =>
        template(goodStatements, {
            ...fn,
            Open: {
                Type: 'AWS::SecretsManager::ResourcePolicy',
                Properties: {
                    SecretId: secret,
                    ResourcePolicy: {
                        Statement: [
                            { Effect: effect, Action: 'secretsmanager:GetSecretValue', Resource: '*', ...principal },
                        ],
                    },
                },
            },
        })
    const own = { 'Fn::GetAtt': ['Role', 'Arn'] }

    it.each([
        ['anyone', { Principal: '*' }],
        ['any AWS principal', { Principal: { AWS: '*' } }],
        ['an account', { Principal: { AWS: 'arn:aws:iam::111122223333:root' } }],
        ['a service', { Principal: { Service: 'lambda.amazonaws.com' } }],
        ['everyone but a role', { NotPrincipal: { AWS: own } }],
        ['a role no function runs as', { Principal: { AWS: { 'Fn::GetAtt': ['Stray', 'Arn'] } } }],
        ['an own role beside anyone', { Principal: { AWS: [own, '*'] } }],
        ['an own role with a second intrinsic beside it', { Principal: { AWS: { ...own, 'Fn::Sub': '*' } } }],
    ])('fails one that lets in %s', (_, principal) => {
        expect(secretGrantProblems(open(principal))).toEqual([PROBLEM])
    })

    it('fails one on a secret it cannot tell is another, by ARN', () => {
        const arn = 'arn:aws:secretsmanager:us-east-1:111122223333:secret:db-AbCdEf'
        expect(secretGrantProblems(open({ Principal: '*' }, arn))).toEqual([PROBLEM])
    })

    it("passes one that names only a role the stack's own functions run as, and a Deny", () => {
        expect(secretGrantProblems(open({ Principal: { AWS: own } }))).toEqual([])
        expect(secretGrantProblems(open({ Principal: { AWS: [own] } }))).toEqual([])
        expect(secretGrantProblems(open({ Principal: '*' }, ref('Secret'), 'Deny'))).toEqual([])
    })

    it("leaves a resource policy on another secret of the stack to that secret's owner", () => {
        expect(secretGrantProblems(open({ Principal: '*' }, ref('Other')))).toEqual([])
    })
})

describe('secretGrantProblems', () => {
    it('passes grants naming the cluster’s own secret, or its attachment', () => {
        expect(secretGrantProblems(template(goodStatements))).toEqual([])
        const viaAttachment = [{ Effect: 'Allow', Action: 'secretsmanager:GetSecretValue', Resource: ref('Attach') }]
        expect(secretGrantProblems(template(viaAttachment))).toEqual([])
    })

    it.each([
        ['another secret', { Effect: 'Allow', Action: 'secretsmanager:GetSecretValue', Resource: ref('Other') }],
        ['a wildcard', { Effect: 'Allow', Action: 'secretsmanager:GetSecretValue', Resource: '*' }],
        ['a NotAction grant', { Effect: 'Allow', NotAction: 'iam:*', Resource: ref('Other') }],
    ])('fails %s', (_, statement) => {
        expect(secretGrantProblems(template([statement]))).toHaveLength(1)
    })

    it('fails when nothing grants the secret at all', () => {
        expect(secretGrantProblems(template([]))).toHaveLength(1)
    })

    it('does not count a Deny statement', () => {
        const t = template([...goodStatements, { Effect: 'Deny', Action: '*', Resource: '*' }])
        expect(secretGrantProblems(t)).toEqual([])
    })

    it('fails an AWS-managed policy the check cannot read', () => {
        const t = template(goodStatements, {}, ['arn:aws:iam::aws:policy/AdministratorAccess'])
        expect(secretGrantProblems(t)[0]).toContain(
            'no role, user or group attaches an AWS-managed policy the check cannot read',
        )
    })

    it('allows a managed policy defined in the stack, and reads its grants', () => {
        const t = template(goodStatements, {
            Managed: {
                Type: 'AWS::IAM::ManagedPolicy',
                Properties: { PolicyDocument: { Statement: [{ Effect: 'Allow', Action: '*', Resource: '*' }] } },
            },
            Role: { Type: 'AWS::IAM::Role', Properties: { ManagedPolicyArns: [ref('Managed')] } },
        })
        // Readable, so not "unreadable" — but its wildcard grant is read and fails the secret check.
        const problems = secretGrantProblems(t)
        expect(problems).toEqual([
            'every Secrets Manager grant names the cluster’s own secret, or reads the erasure log’s key, alone',
        ])
    })

    it('reads a role’s inline policies', () => {
        const t = template(goodStatements, {
            Role: {
                Type: 'AWS::IAM::Role',
                Properties: {
                    Policies: [{ PolicyDocument: { Statement: [{ Effect: 'Allow', Action: '*', Resource: '*' }] } }],
                },
            },
        })
        expect(secretGrantProblems(t)).toHaveLength(1)
    })
})

describe('failClosedEnvironmentProblems', () => {
    it('passes APP_MODE real with no demo or e2e switch', () => {
        expect(failClosedEnvironmentProblems({ APP_MODE: 'real', PORT: '3000' })).toEqual([])
    })

    it.each([[{}], [{ APP_MODE: 'simulated' }], [{ APP_MODE: 'REAL' }]])('fails APP_MODE %j', (env) => {
        expect(failClosedEnvironmentProblems(env)).toHaveLength(1)
    })

    it.each([['DEMO_MODE'], ['E2E_BUILD']])('fails %s present, whatever its value', (name) => {
        for (const value of ['1', 'false', '', undefined]) {
            expect(failClosedEnvironmentProblems({ APP_MODE: 'real', [name]: value })).toEqual([
                `${name} is set in the final environment`,
            ])
        }
    })
})

describe('migratorBundleProblems', () => {
    const sources = ['packages/kit/src/db/migrations/index.ts', 'apps/x/src/app-config/db/migrations/index.ts']
    const migrations = ['1001_tickets']
    const good = `// ${sources[0]}\nfoo\n// ${sources[1]}\n"1001_tickets": up\n`

    it('passes a bundle with the sources and migrations', () => {
        expect(migratorBundleProblems({ code: good, sources, migrations })).toEqual([])
    })

    it('fails when there is no bundle', () => {
        expect(migratorBundleProblems({ code: undefined, sources, migrations })).toHaveLength(1)
    })

    it('fails a source comment that is missing (as a minified bundle would)', () => {
        const problems = migratorBundleProblems({ code: good.replace(`// ${sources[1]}\n`, ''), sources, migrations })
        expect(problems).toHaveLength(1)
        expect(problems[0]).toContain(sources[1])
    })

    it('fails a missing migration', () => {
        const problems = migratorBundleProblems({ code: good, sources, migrations: ['1001_tickets', '1002_other'] })
        expect(problems).toHaveLength(1)
        expect(problems[0]).toContain('1002_other')
    })

    it('fails code from test-fixture', () => {
        const problems = migratorBundleProblems({
            code: `${good}// packages/kit/test-fixture/x.ts\n`,
            sources,
            migrations,
        })
        expect(problems).toHaveLength(1)
        expect(problems[0]).toContain('test-fixture')
    })
})

describe('lambdaFunction', () => {
    const resources: Resources = {
        ServerFn: {
            Type: 'AWS::Lambda::Function',
            Properties: { Environment: { Variables: { A: '1' } }, VpcConfig: {} },
        },
        MigratorProviderFn: { Type: 'AWS::Lambda::Function' },
        MigratorFn: { Type: 'AWS::Lambda::Function' },
    }

    it('reads the id, VPC membership and environment', () => {
        expect(lambdaFunction(resources, 'Server')).toEqual({ id: 'ServerFn', inVpc: true, env: { A: '1' } })
    })

    it('skips provider functions and defaults an empty environment', () => {
        expect(lambdaFunction(resources, 'Migrator')).toEqual({ id: 'MigratorFn', inVpc: false, env: {} })
    })

    it('throws when the function is missing', () => {
        expect(() => lambdaFunction(resources, 'Nope')).toThrow(/no Nope function/)
    })
})

describe('lambdaBundles', () => {
    it('reads index.mjs and index.js from each staged asset, and skips the rest', () => {
        const dir = makeTestTmpDir('assembly-checks-')
        const stage = (name: string, file?: string) => {
            mkdirSync(path.join(dir, `asset.${name}`))
            if (file) writeFileSync(path.join(dir, `asset.${name}`, file), `code of ${name}`)
        }
        stage('aaa', 'index.mjs')
        stage('bbb', 'index.js')
        stage('ccc')
        const fn = (key?: string): Resources[string] => ({
            Type: 'AWS::Lambda::Function',
            Properties: key ? { Code: { S3Key: `${key}.zip` } } : {},
        })
        const resources: Resources = {
            A: fn('aaa'),
            B: fn('bbb'),
            C: fn('ccc'),
            D: fn('missing'),
            E: fn(),
            F: { Type: 'AWS::S3::Bucket' },
        }
        expect(Object.fromEntries(lambdaBundles(resources, dir))).toEqual({ A: 'code of aaa', B: 'code of bbb' })
    })
})

// The owner's decision of 2026-12-01: beside the cluster's own secret, the only Secrets Manager grant allowed is read on
// the erasure log's key, the secret the server's ERASURE_LOG_KEY_SECRET_ARN names (ADR-0016 decision 7). Only the
// SERVER's variable names it, only the server's role may hold the read, and only a secret the stack generates is one
// (safeinsights/sssb#101, review item C-M1).
describe("the erasure log's key", () => {
    const MESSAGE = 'every Secrets Manager grant names the cluster’s own secret, or reads the erasure log’s key, alone'
    const READ = ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret']
    const GENERATED = { GenerateSecretString: { PasswordLength: 64, ExcludePunctuation: true, IncludeSpace: false } }
    const roleOf = (role: string) => ({ 'Fn::GetAtt': [role, 'Arn'] })
    /** A Lambda function running as `role`, with the given variables. */
    const fn = (role: string, variables: Record<string, unknown> = {}) => ({
        Type: 'AWS::Lambda::Function',
        Properties: { Role: roleOf(role), Environment: { Variables: variables } },
    })
    /** An `AWS::IAM::Policy` attached to `roles`, as CDK's grants write one. */
    const policy = (roles: string[], statements: Statement[]) => ({
        Type: 'AWS::IAM::Policy',
        Properties: { Roles: roles.map(ref), PolicyDocument: { Statement: statements } },
    })
    /** What SssbApp sets on its server alone, beside the key: the server is the function that names both. */
    const EDGE = { SSSB_EDGE: 'cloudfront' }
    /**
     * SssbApp's shape: the server (`ServerFn`, under SssbApp's `Default` id) naming the key and setting `SSSB_EDGE`, its
     * role's own policy holding `statements`, and the migrator beside it. `extra` adds or replaces resources.
     */
    const withKey = (statements: Statement[], arn: unknown = ref('Key'), extra: Resources = {}) =>
        template(goodStatements, {
            Key: { Type: 'AWS::SecretsManager::Secret', Properties: GENERATED },
            Other: { Type: 'AWS::SecretsManager::Secret', Properties: GENERATED },
            ServerFn: fn('ServerRole', { ERASURE_LOG_KEY_SECRET_ARN: arn, ...EDGE }),
            ServerRole: { Type: 'AWS::IAM::Role', Properties: {} },
            ServerPolicy: policy(['ServerRole'], statements),
            MigratorFn: fn('MigratorRole'),
            MigratorRole: { Type: 'AWS::IAM::Role', Properties: {} },
            ...extra,
        })
    const readKey = { Effect: 'Allow', Action: READ, Resource: ref('Key') }

    it('may be read by the server, alone or beside the cluster’s secret in one statement, or in its role’s own policy', () => {
        expect(secretGrantProblems(withKey([readKey]))).toEqual([])
        expect(
            secretGrantProblems(withKey([{ Effect: 'Allow', Action: READ, Resource: [ref('Secret'), ref('Key')] }])),
        ).toEqual([])
        const inline = {
            ServerPolicy: policy(['ServerRole'], []),
            ServerRole: {
                Type: 'AWS::IAM::Role',
                Properties: { Policies: [{ PolicyName: 'p', PolicyDocument: { Statement: [readKey] } }] },
            },
        }
        expect(secretGrantProblems(withKey([], ref('Key'), inline))).toEqual([])
    })

    it.each([
        ['another secret, read', { Effect: 'Allow', Action: READ, Resource: ref('Other') }],
        ['another secret beside the key', { Effect: 'Allow', Action: READ, Resource: [ref('Key'), ref('Other')] }],
        ['a write to the key', { Effect: 'Allow', Action: 'secretsmanager:PutSecretValue', Resource: ref('Key') }],
        ['every action on the key', { Effect: 'Allow', Action: 'secretsmanager:*', Resource: ref('Key') }],
        ['a NotAction on the key', { Effect: 'Allow', NotAction: 'secretsmanager:DeleteSecret', Resource: ref('Key') }],
        ['a wildcard resource', { Effect: 'Allow', Action: READ, Resource: '*' }],
    ])('refuses %s', (_, statement) => {
        expect(secretGrantProblems(withKey([statement]))).toContain(MESSAGE)
    })

    it('is no key when the server does not name it by Ref, or the name is not a secret', () => {
        const read = [readKey]
        expect(secretGrantProblems(withKey(read, 'arn:aws:secretsmanager:us-east-1:1:secret:k'))).toContain(MESSAGE)
        expect(secretGrantProblems(withKey(read, { Ref: 'Key', Extra: 1 }))).toContain(MESSAGE)
        expect(secretGrantProblems(withKey(read, ref('Key'), { Key: { Type: 'AWS::S3::Bucket' } }))).toContain(MESSAGE)
    })

    it('refuses the read on any role but the server’s: the Migrator’s', () => {
        const t = withKey([], ref('Key'), { MigratorPolicy: policy(['MigratorRole'], [readKey]) })
        expect(secretGrantProblems(t)).toContain(MESSAGE)
    })

    // safeinsights/sssb#405: a CodeBuild job runner boots without the key (a job handler never uses the erasure log), so
    // a stack that builds one beside the server, on a role of its own, passes; the same runner given the key does not.
    describe('beside a CodeBuild job runner on a role of its own', () => {
        const runner = (statements: Statement[]) => ({
            RunnerProject: {
                Type: 'AWS::CodeBuild::Project',
                Properties: {
                    ServiceRole: roleOf('RunnerRole'),
                    Environment: { EnvironmentVariables: [{ Name: 'STORAGE_BUCKET', Value: 'bucket' }] },
                },
            },
            RunnerRole: { Type: 'AWS::IAM::Role', Properties: {} },
            RunnerPolicy: policy(['RunnerRole'], statements),
        })
        // The runner's handlers query the database, so it reads the cluster's own secret, as any function may.
        const clusterRead = { Effect: 'Allow', Action: READ, Resource: ref('Secret') }

        it('passes while the key is read by the server alone', () => {
            expect(secretGrantProblems(withKey([readKey], ref('Key'), runner([clusterRead])))).toEqual([])
        })

        it('refuses the runner given the key', () => {
            expect(secretGrantProblems(withKey([readKey], ref('Key'), runner([clusterRead, readKey])))).toContain(
                MESSAGE,
            )
        })
    })

    it('refuses a policy that gives the server’s read to another role too', () => {
        const t = withKey([], ref('Key'), { ServerPolicy: policy(['ServerRole', 'MigratorRole'], [readKey]) })
        expect(secretGrantProblems(t)).toContain(MESSAGE)
        const toUser = policy(['ServerRole'], [readKey])
        const user = { ...toUser, Properties: { ...toUser.Properties, Users: [ref('Someone')] } }
        expect(secretGrantProblems(withKey([], ref('Key'), { ServerPolicy: user }))).toContain(MESSAGE)
    })

    it('refuses a secret another function’s ERASURE_LOG_KEY_SECRET_ARN names', () => {
        const t = withKey([readKey], ref('Key'), {
            WorkerFn: fn('WorkerRole', { ERASURE_LOG_KEY_SECRET_ARN: ref('Other') }),
            WorkerRole: { Type: 'AWS::IAM::Role', Properties: {} },
            WorkerPolicy: policy(['WorkerRole'], [{ Effect: 'Allow', Action: READ, Resource: ref('Other') }]),
        })
        expect(secretGrantProblems(t)).toContain(MESSAGE)
    })

    it('refuses the key when another function runs as the server’s role', () => {
        const t = withKey([readKey], ref('Key'), { WorkerFn: fn('ServerRole') })
        expect(secretGrantProblems(t)).toContain(MESSAGE)
    })

    it('refuses the key when it cannot tell which function is the server', () => {
        const t = withKey([readKey], ref('Key'), {
            ServerTwoFn: fn('ServerTwoRole', { ERASURE_LOG_KEY_SECRET_ARN: ref('Key'), ...EDGE }),
            ServerTwoRole: { Type: 'AWS::IAM::Role', Properties: {} },
        })
        expect(secretGrantProblems(t)).toContain(MESSAGE)
    })

    it('refuses an imported secret: one the stack does not generate', () => {
        const supplied = { Key: { Type: 'AWS::SecretsManager::Secret', Properties: { SecretString: 'carried-over' } } }
        expect(secretGrantProblems(withKey([readKey], ref('Key'), supplied))).toContain(MESSAGE)
        const both = { Key: { Type: 'AWS::SecretsManager::Secret', Properties: { ...GENERATED, SecretString: 'x' } } }
        expect(secretGrantProblems(withKey([readKey], ref('Key'), both))).toContain(MESSAGE)
    })

    it('refuses a resource policy on the key that lets in anyone but the stack’s own functions', () => {
        const problems = secretGrantProblems(
            withKey([readKey], ref('Key'), {
                KeyPolicy: {
                    Type: 'AWS::SecretsManager::ResourcePolicy',
                    Properties: {
                        SecretId: ref('Key'),
                        ResourcePolicy: {
                            Statement: [{ Effect: 'Allow', Principal: '*', Action: READ, Resource: '*' }],
                        },
                    },
                },
            }),
        )
        expect(problems.some((problem) => problem.includes('resource policy'))).toBe(true)
    })

    // A resource policy on the key grants with no IAM statement at all, and the stack's other functions' roles are no
    // more entitled to the key than anyone else's: any resource policy on it is refused (review round 1, P1 and P1b).
    const KEY_POLICY = 'no resource policy is on the erasure log’s key'
    const keyPolicy = (secretId: unknown, action: unknown) => ({
        Type: 'AWS::SecretsManager::ResourcePolicy',
        Properties: {
            SecretId: secretId,
            ResourcePolicy: {
                Statement: [
                    { Effect: 'Allow', Principal: { AWS: roleOf('MigratorRole') }, Action: action, Resource: '*' },
                ],
            },
        },
    })
    it.each([
        ['a read by the Migrator’s role', ref('Key'), 'secretsmanager:GetSecretValue'],
        ['every action by the Migrator’s role', ref('Key'), 'secretsmanager:*'],
        [
            'a policy on a secret it cannot tell is another',
            { 'Fn::GetAtt': ['Key', 'Id'] },
            'secretsmanager:GetSecretValue',
        ],
    ])('refuses any resource policy on the key: %s', (_, secretId, action) => {
        const problems = secretGrantProblems(withKey([readKey], ref('Key'), { KeyPolicy: keyPolicy(secretId, action) }))
        expect(problems.filter((problem) => problem.startsWith(KEY_POLICY))).toEqual([`${KEY_POLICY}: KeyPolicy`])
    })

    it('leaves a resource policy on the cluster’s secret to its own check when there is a key', () => {
        const t = withKey([readKey], ref('Key'), {
            SecretPolicy: keyPolicy(ref('Secret'), 'secretsmanager:GetSecretValue'),
        })
        expect(secretGrantProblems(t)).toEqual([])
    })

    // The cluster's secret is as often named by its attachment, whose Ref is the secret's ARN (review round 2, G1).
    it('leaves a resource policy on the cluster’s secret, named by its attachment, to its own check', () => {
        const t = withKey([readKey], ref('Key'), {
            SecretPolicy: keyPolicy(ref('Attach'), 'secretsmanager:GetSecretValue'),
        })
        expect(secretGrantProblems(t)).toEqual([])
    })

    it('refuses a resource policy on an attachment of the key, and a grant on the key attached to the cluster', () => {
        const attached = {
            KeyAttach: {
                Type: 'AWS::SecretsManager::SecretTargetAttachment',
                Properties: { TargetId: ref('Elsewhere'), SecretId: ref('Key') },
            },
            KeyPolicy: keyPolicy(ref('KeyAttach'), 'secretsmanager:GetSecretValue'),
        }
        const problems = secretGrantProblems(withKey([readKey], ref('Key'), attached))
        expect(problems.filter((problem) => problem.startsWith(KEY_POLICY))).toEqual([`${KEY_POLICY}: KeyPolicy`])
        // Attached to the cluster, the key is still the key: the Migrator may not read it as the cluster's secret, by the
        // key's name or by its attachment's.
        for (const resource of [ref('Key'), ref('KeyAttach')]) {
            const onCluster = withKey([readKey], ref('Key'), {
                KeyAttach: {
                    Type: 'AWS::SecretsManager::SecretTargetAttachment',
                    Properties: { TargetId: ref('Cluster'), SecretId: ref('Key') },
                },
                MigratorPolicy: policy(['MigratorRole'], [{ ...readKey, Resource: resource }]),
            })
            expect(secretGrantProblems(onCluster)).toContain(MESSAGE)
        }
    })

    // Anything else that runs as the server's role reads the key as the server does (review round 1, P2, P2b, P4).
    it.each([
        ['a function whose role is the server’s, by Fn::Sub', { 'Fn::Sub': '${ServerRole.Arn}' }],
        ['a function whose role is the server’s, by Fn::Join', { 'Fn::Join': ['', [roleOf('ServerRole')]] }],
        ['a function whose role is an ARN the check cannot place', 'arn:aws:iam::1:role/somebody'],
    ])('refuses the key beside %s', (_, role) => {
        const worker = { Type: 'AWS::Lambda::Function', Properties: { Role: role } }
        const problems = secretGrantProblems(withKey([readKey], ref('Key'), { WorkerFn: worker }))
        expect(problems).toContain(MESSAGE)
        expect(problems.some((problem) => problem.includes('WorkerFn'))).toBe(true)
    })

    it.each([
        ['a CodeBuild project', 'AWS::CodeBuild::Project', { ServiceRole: roleOf('ServerRole') }],
        [
            'a state machine, by Fn::Sub',
            'AWS::StepFunctions::StateMachine',
            { RoleArn: { 'Fn::Sub': '${ServerRole.Arn}' } },
        ],
        ['an instance profile', 'AWS::IAM::InstanceProfile', { Roles: [ref('ServerRole')] }],
        ['an ECS task', 'AWS::ECS::TaskDefinition', { TaskRoleArn: roleOf('ServerRole') }],
        ['a schedule’s target', 'AWS::Scheduler::Schedule', { Target: { Arn: 'x', RoleArn: roleOf('ServerRole') } }],
        ['a rule’s target', 'AWS::Events::Rule', { Targets: [{ Id: 't', RoleArn: roleOf('ServerRole') }] }],
        ['a nested stack it is handed to', 'AWS::CloudFormation::Stack', { Parameters: { R: roleOf('ServerRole') } }],
    ])('refuses the key when %s runs as the server’s role', (_, type, properties) => {
        const t = withKey([readKey], ref('Key'), { Runner: { Type: type, Properties: properties } })
        const problems = secretGrantProblems(t)
        expect(problems).toContain(MESSAGE)
        expect(problems.some((problem) => problem.includes(`Runner (${type})`))).toBe(true)
    })

    // What the refusal says: a function may run as the role; any other resource is refused for naming it, which only a
    // type known to run no code may do (safeinsights/sssb#406), whether or not it runs as it.
    it('says a resource outside the types that run no code names the server’s role, and a function may run as it', () => {
        const named = secretGrantProblems(
            withKey([readKey], ref('Key'), {
                Runner: { Type: 'AWS::Future::Runner', Properties: { R: ref('ServerRole') } },
            }),
        )
        expect(named.join('\n')).toContain(
            'names the server’s role ServerRole, which only a resource that runs no code may name (safeinsights/sssb#406): Runner (AWS::Future::Runner)',
        )
        expect(named.join('\n')).not.toContain('may run as')
        const running = secretGrantProblems(withKey([readKey], ref('Key'), { WorkerFn: fn('ServerRole') }))
        expect(running.join('\n')).toContain(
            'may run as the server’s role ServerRole: WorkerFn (AWS::Lambda::Function)',
        )
    })

    // Every type is read but a few known not to run code as a role: one this check has never heard of, naming the
    // server's role anywhere in its properties, is refused (review round 3, H1 and H2).
    it.each([
        [
            'a Synthetics canary',
            'AWS::Synthetics::Canary',
            { ExecutionRoleArn: roleOf('ServerRole'), Code: { Handler: 'i.h', Script: 'x' } },
        ],
        ['a SAM function', 'AWS::Serverless::Function', { Role: roleOf('ServerRole'), InlineCode: 'x' }],
        ['a type the check has never heard of', 'AWS::Future::Runner', { Deep: [{ As: ref('ServerRole') }] }],
    ])('refuses the key when %s names the server’s role', (_, type, properties) => {
        const t = withKey([readKey], ref('Key'), { Runner: { Type: type, Properties: properties } })
        const problems = secretGrantProblems(t)
        expect(problems).toContain(MESSAGE)
        expect(problems.some((problem) => problem.includes(`Runner (${type})`))).toBe(true)
    })

    // A name the role's RoleName gives it can be written out in full, where no token shows (review round 2, G3).
    it.each([
        ['a literal ARN', 'arn:aws:iam::111111111111:role/app-server'],
        ['its bare name', 'app-server'],
    ])('refuses the key when a CodeBuild project runs as the server’s role by %s', (_, serviceRole) => {
        const t = withKey([readKey], ref('Key'), {
            ServerRole: { Type: 'AWS::IAM::Role', Properties: { RoleName: 'app-server' } },
            Build: { Type: 'AWS::CodeBuild::Project', Properties: { ServiceRole: serviceRole } },
        })
        const problems = secretGrantProblems(t)
        expect(problems).toContain(MESSAGE)
        expect(problems.some((problem) => problem.includes('Build (AWS::CodeBuild::Project)'))).toBe(true)
        const other = { Type: 'AWS::CodeBuild::Project', Properties: { ServiceRole: `${serviceRole}-reports` } }
        expect(secretGrantProblems({ ...t, Build: other })).toEqual([])
    })

    // Naming the role is not running as it for the few types known to run no code (RUNS_NO_CODE: policies, an alarm, a
    // dashboard, a KMS key), and a resource that names another role runs as that one (review rounds 2 and 3, G5, G13,
    // G14).
    it.each([
        [
            'a bucket policy granting the server’s role',
            {
                Type: 'AWS::S3::BucketPolicy',
                Properties: {
                    Bucket: ref('Bucket'),
                    PolicyDocument: {
                        Statement: [
                            { Effect: 'Allow', Principal: { AWS: roleOf('ServerRole') }, Action: 's3:GetObject' },
                        ],
                    },
                },
            },
        ],
        [
            'an alarm whose description names it',
            { Type: 'AWS::CloudWatch::Alarm', Properties: { AlarmDescription: 'ServerRole errors' } },
        ],
        [
            'a dashboard whose body names it',
            { Type: 'AWS::CloudWatch::Dashboard', Properties: { DashboardBody: '{"title":"ServerRole"}' } },
        ],
        [
            'a key policy letting it decrypt',
            {
                Type: 'AWS::KMS::Key',
                Properties: {
                    KeyPolicy: {
                        Statement: [
                            { Effect: 'Allow', Principal: { AWS: roleOf('ServerRole') }, Action: 'kms:Decrypt' },
                        ],
                    },
                },
            },
        ],
        [
            'a schedule invoking the server on a role of its own',
            {
                Type: 'AWS::Scheduler::Schedule',
                Properties: { Target: { Arn: roleOf('ServerFn'), RoleArn: roleOf('MigratorRole') } },
            },
        ],
    ])('leaves the key to the server beside %s', (_, resource) => {
        expect(secretGrantProblems(withKey([readKey], ref('Key'), { Beside: resource }))).toEqual([])
    })

    // SssbApp under a construct id of its own prefixes every logical id: the server is the function that names the key
    // and sets SSSB_EDGE (review rounds 2 and 3, the idapp repro).
    it('finds the server by the key it names, whatever its logical id', () => {
        const renamed = withKey([readKey])
        renamed['AppServer1A2B3C4D'] = renamed['ServerFn']!
        delete renamed['ServerFn']
        expect(secretGrantProblems(renamed)).toEqual([])
        const unnamed = withKey([readKey])
        unnamed['AppFn'] = unnamed['ServerFn']!
        delete unnamed['ServerFn']
        expect(secretGrantProblems(unnamed)).toEqual([])
    })

    it('says so when it finds no single server function', () => {
        const two = secretGrantProblems(
            withKey([readKey], ref('Key'), {
                WorkerFn: fn('WorkerRole', { ERASURE_LOG_KEY_SECRET_ARN: ref('Key'), ...EDGE }),
                WorkerRole: { Type: 'AWS::IAM::Role', Properties: {} },
            }),
        )
        expect(two).toContain(MESSAGE)
        expect(
            two.some((problem) =>
                problem.includes(
                    'several Lambda functions name ERASURE_LOG_KEY_SECRET_ARN and set SSSB_EDGE: ServerFn, WorkerFn',
                ),
            ),
        ).toBe(true)
    })

    // Naming the key is not enough to be the server: it also sets what SssbApp sets on its server alone, so another
    // function (or the Migrator) naming a generated secret, where the server names no key (storage `none`), is not taken
    // for it (review round 3, H3 and H4).
    it.each([
        [
            'another function names it and reads it',
            {
                ReporterFn: fn('ReporterRole', { ERASURE_LOG_KEY_SECRET_ARN: ref('Key') }),
                ReporterRole: { Type: 'AWS::IAM::Role', Properties: {} },
                ReporterPolicy: policy(['ReporterRole'], [readKey]),
            },
        ],
        [
            'the Migrator names it and reads it',
            {
                MigratorFn: fn('MigratorRole', { ERASURE_LOG_KEY_SECRET_ARN: ref('Key') }),
                MigratorPolicy: policy(['MigratorRole'], [readKey]),
            },
        ],
    ])('refuses the key where the server names none and %s', (_, extra) => {
        const t = withKey([], ref('Key'), { ServerFn: fn('ServerRole', EDGE), ...extra })
        const problems = secretGrantProblems(t)
        expect(problems).toContain(MESSAGE)
        expect(problems.some((problem) => problem.includes('names ERASURE_LOG_KEY_SECRET_ARN sets SSSB_EDGE'))).toBe(
            true,
        )
    })

    it('takes no function for the server by the key alone', () => {
        const plain = withKey([readKey], ref('Key'), {
            ServerFn: fn('ServerRole', { ERASURE_LOG_KEY_SECRET_ARN: ref('Key') }),
        })
        expect(secretGrantProblems(plain)).toContain(MESSAGE)
    })
})

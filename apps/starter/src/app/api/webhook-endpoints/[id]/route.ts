// One of the team's outbound webhook endpoints: turned on or off, or removed (SSSB's handlers).
export {
    updateWebhookEndpointPATCH as PATCH,
    deleteWebhookEndpointDELETE as DELETE,
} from '@sssb/kit/server-lib/webhook-endpoint-handlers'

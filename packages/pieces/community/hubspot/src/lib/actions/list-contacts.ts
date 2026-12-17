import { createAction, Property } from '@activepieces/pieces-framework';
import { AuthenticationType, httpClient, HttpMethod } from '@activepieces/pieces-common';
import { getHubspotAccessToken, hubspotAuth } from '../auth';
import { listContactsOutputSchema } from '../output-schemas';

/** The properties one page asks for: name, every mail address, the phone numbers and the change time. */
export const LIST_CONTACTS_PROPERTIES = [
	'firstname',
	'lastname',
	'email',
	'hs_additional_emails',
	'phone',
	'mobilephone',
	'lastmodifieddate',
] as const;

/** HubSpot's own bounds for `limit` on GET /crm/v3/objects/contacts. */
export const LIST_CONTACTS_MAX_LIMIT = 100;
const DEFAULT_LIMIT = 100;

type HubspotContactPage = {
	results?: Array<{
		id?: string | number;
		properties?: Record<string, string | null | undefined>;
		updatedAt?: string;
		archived?: boolean;
	}>;
	paging?: { next?: { after?: string } };
};

export type ListedContact = {
	id: string;
	name: string | null;
	firstname: string | null;
	lastname: string | null;
	emails: Array<{ value: string; primary: boolean }>;
	phones: Array<{ value: string; kind: 'phone' | 'mobile' }>;
	updated_at: string | null;
	archived: boolean;
};

export const listContactsAction = createAction({
	auth: hubspotAuth,
	name: 'list-contacts',
	classification: 'READ',
	displayName: 'List Contacts',
	description: 'Lists one page of the contacts in the account, with name, every email address, phone numbers and the last change.',
	audience: 'both',
	outputSchema: listContactsOutputSchema,
	aiMetadata: {
		description:
			'List one page of the CRM contacts of the account, at most 100 per page, oldest first. Each contact has id, name, first and last name, every email address (the primary one first, then the additional ones), phone and mobile number, when it last changed and whether it is archived. The answer has contacts and next_cursor: pass next_cursor as After to read the next page; it is null on the last page. Archived returns only the archived contacts instead of the active ones. Read-only, safe to retry.',
		idempotent: true,
	},
	props: {
		limit: Property.Number({
			displayName: 'Limit',
			description: `How many contacts one page holds, 1 to ${LIST_CONTACTS_MAX_LIMIT}.`,
			required: false,
			defaultValue: DEFAULT_LIMIT,
		}),
		after: Property.ShortText({
			displayName: 'After',
			description: 'The next_cursor of the previous page; omit for the first page.',
			required: false,
		}),
		archived: Property.Checkbox({
			displayName: 'Archived',
			description: 'List the archived contacts instead of the active ones.',
			required: false,
			defaultValue: false,
		}),
	},
	async run(context) {
		const { limit, after, archived } = context.propsValue;
		const queryParams: Record<string, string> = {
			limit: String(pageLimit(limit)),
			properties: LIST_CONTACTS_PROPERTIES.join(','),
			archived: archived === true ? 'true' : 'false',
		};
		const cursor = (after ?? '').trim();
		if (cursor !== '') {
			queryParams['after'] = cursor;
		}

		const response = await httpClient.sendRequest<HubspotContactPage>({
			method: HttpMethod.GET,
			url: 'https://api.hubapi.com/crm/v3/objects/contacts',
			queryParams,
			authentication: {
				type: AuthenticationType.BEARER_TOKEN,
				token: getHubspotAccessToken(context.auth),
			},
		});

		const contacts = (response.body?.results ?? [])
			.map(toListedContact)
			.filter((contact): contact is ListedContact => contact !== null);
		const next = response.body?.paging?.next?.after;
		return {
			contacts,
			next_cursor: typeof next === 'string' && next.trim() !== '' ? next : null,
		};
	},
});

function pageLimit(value: number | undefined): number {
	const limit = value ?? DEFAULT_LIMIT;
	if (!Number.isInteger(limit) || limit < 1 || limit > LIST_CONTACTS_MAX_LIMIT) {
		throw new Error(`Limit must be a whole number from 1 to ${LIST_CONTACTS_MAX_LIMIT}.`);
	}
	return limit;
}

function text(value: unknown): string | null {
	if (typeof value !== 'string') {
		return null;
	}
	const trimmed = value.trim();
	return trimmed === '' ? null : trimmed;
}

/** HubSpot keeps the further addresses of a contact as one `;`-separated property. */
function emailsOf(properties: Record<string, string | null | undefined>): ListedContact['emails'] {
	const out: ListedContact['emails'] = [];
	const seen = new Set<string>();
	const add = (value: string | null, primary: boolean) => {
		if (value === null || seen.has(value.toLowerCase())) {
			return;
		}
		seen.add(value.toLowerCase());
		out.push({ value, primary });
	};
	add(text(properties['email']), true);
	for (const part of (properties['hs_additional_emails'] ?? '').split(';')) {
		add(text(part), false);
	}
	return out;
}

function phonesOf(properties: Record<string, string | null | undefined>): ListedContact['phones'] {
	const out: ListedContact['phones'] = [];
	const phone = text(properties['phone']);
	const mobile = text(properties['mobilephone']);
	if (phone !== null) {
		out.push({ value: phone, kind: 'phone' });
	}
	if (mobile !== null && mobile !== phone) {
		out.push({ value: mobile, kind: 'mobile' });
	}
	return out;
}

function toListedContact(raw: NonNullable<HubspotContactPage['results']>[number]): ListedContact | null {
	const id = raw?.id === undefined || raw?.id === null ? null : text(String(raw.id));
	if (id === null) {
		return null;
	}
	const properties = raw.properties ?? {};
	const firstname = text(properties['firstname']);
	const lastname = text(properties['lastname']);
	const name = [firstname, lastname].filter((part): part is string => part !== null).join(' ');
	return {
		id,
		name: name === '' ? null : name,
		firstname,
		lastname,
		emails: emailsOf(properties),
		phones: phonesOf(properties),
		updated_at: text(properties['lastmodifieddate']) ?? text(raw.updatedAt),
		archived: raw.archived === true,
	};
}

import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppConnectionType } from '@activepieces/pieces-framework';
import { HttpMethod, httpClient } from '@activepieces/pieces-common';
import { hubspot } from '../src/index';
import { LIST_CONTACTS_PROPERTIES, listContactsAction } from '../src/lib/actions/list-contacts';

const oauth = { type: AppConnectionType.OAUTH2, access_token: 'oauth-t0k3n', data: {} };
const privateApp = { type: AppConnectionType.CUSTOM_AUTH, props: { access_token: 'pat-t0k3n' } };

function ok(body: unknown) {
	return { status: 200, headers: {}, body };
}

function run(propsValue: Record<string, unknown>, auth: unknown = oauth) {
	return listContactsAction.run({ auth, propsValue } as never) as Promise<{
		contacts: Array<Record<string, unknown>>;
		next_cursor: string | null;
	}>;
}

function requests(spy: ReturnType<typeof vi.spyOn>) {
	return spy.mock.calls.map(([request]) => request as {
		method: HttpMethod;
		url: string;
		queryParams?: Record<string, string>;
		authentication?: { token?: string };
	});
}

function contact(id: string, properties: Record<string, string | null>, archived = false) {
	return { id, properties, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-12-01T10:00:00Z', archived };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe('list-contacts', () => {
	it('is one of the piece actions and a read', () => {
		expect(hubspot.actions()['list-contacts']).toBe(listContactsAction);
		expect(listContactsAction.classification).toBe('READ');
		expect(Object.keys(listContactsAction.props).sort()).toEqual(['after', 'archived', 'limit']);
	});

	it('asks for one bounded page of contacts with the person properties and the active ones by default', async () => {
		const spy = vi.spyOn(httpClient, 'sendRequest').mockResolvedValue(ok({ results: [] }) as never);
		await run({});
		const [request] = requests(spy);
		expect(request.method).toBe(HttpMethod.GET);
		expect(request.url).toBe('https://api.hubapi.com/crm/v3/objects/contacts');
		expect(request.queryParams).toEqual({
			limit: '100',
			properties: 'firstname,lastname,email,hs_additional_emails,phone,mobilephone,lastmodifieddate',
			archived: 'false',
		});
		expect(LIST_CONTACTS_PROPERTIES).toHaveLength(7);
		expect(request.authentication?.token).toBe('oauth-t0k3n');
	});

	it('hands the cursor on as after, and the archived switch as archived=true', async () => {
		const spy = vi.spyOn(httpClient, 'sendRequest').mockResolvedValue(ok({ results: [] }) as never);
		await run({ after: ' 4711 ', limit: 25, archived: true }, privateApp);
		const [request] = requests(spy);
		expect(request.queryParams).toMatchObject({ after: '4711', limit: '25', archived: 'true' });
		expect(request.authentication?.token).toBe('pat-t0k3n');
	});

	it('refuses a limit HubSpot does not take, before calling', async () => {
		const spy = vi.spyOn(httpClient, 'sendRequest');
		for (const limit of [0, 101, 2.5, -1]) {
			await expect(run({ limit })).rejects.toThrow('Limit must be a whole number from 1 to 100');
		}
		expect(spy).not.toHaveBeenCalled();
	});

	it('flattens each contact: every mail address once with the primary first, both phone numbers, change time, archive flag', async () => {
		vi.spyOn(httpClient, 'sendRequest').mockResolvedValue(
			ok({
				results: [
					contact('101', {
						firstname: ' Erika ',
						lastname: 'Mustermann',
						email: 'erika@mustermann.example',
						hs_additional_emails: 'e.mustermann@firma.example; ERIKA@mustermann.example;;privat@mustermann.example',
						phone: '+49 30 1234',
						mobilephone: '+49 170 5678',
						lastmodifieddate: '2026-12-10T08:00:00.000Z',
					}),
					contact('102', { firstname: null, lastname: null, email: null, phone: '+49 30 9', mobilephone: '+49 30 9' }, true),
				],
				paging: { next: { after: '103', link: 'https://api.hubapi.com/crm/v3/objects/contacts?after=103' } },
			}) as never,
		);
		const page = await run({});
		expect(page.next_cursor).toBe('103');
		expect(page.contacts).toEqual([
			{
				id: '101',
				name: 'Erika Mustermann',
				firstname: 'Erika',
				lastname: 'Mustermann',
				emails: [
					{ value: 'erika@mustermann.example', primary: true },
					{ value: 'e.mustermann@firma.example', primary: false },
					{ value: 'privat@mustermann.example', primary: false },
				],
				phones: [
					{ value: '+49 30 1234', kind: 'phone' },
					{ value: '+49 170 5678', kind: 'mobile' },
				],
				updated_at: '2026-12-10T08:00:00.000Z',
				archived: false,
			},
			{
				id: '102',
				name: null,
				firstname: null,
				lastname: null,
				emails: [],
				phones: [{ value: '+49 30 9', kind: 'phone' }],
				updated_at: '2026-12-01T10:00:00Z',
				archived: true,
			},
		]);
	});

	it('says the last page by a null cursor and drops an entry without an id', async () => {
		vi.spyOn(httpClient, 'sendRequest').mockResolvedValue(
			ok({ results: [{ properties: { firstname: 'Max' } }, contact('7', { firstname: 'Max' })] }) as never,
		);
		const page = await run({});
		expect(page.next_cursor).toBeNull();
		expect(page.contacts.map((c) => c['id'])).toEqual(['7']);
	});

	it('declares its answer as one list of contacts and the next cursor', () => {
		const fields = listContactsAction.outputSchema?.fields ?? [];
		expect(fields.map((f) => f.key)).toEqual(['contacts', 'next_cursor']);
		const items = fields[0].listItems ?? [];
		expect(items.map((f) => f.key)).toEqual(['id', 'name', 'firstname', 'lastname', 'emails', 'phones', 'updated_at', 'archived']);
	});
});

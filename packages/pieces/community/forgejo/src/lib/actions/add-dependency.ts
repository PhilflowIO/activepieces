import { Property, createAction } from '@activepieces/pieces-framework';
import { forgejoAuth, forgejoConnection } from '../auth';
import { forgejoIssues } from '../common/issues';
import { forgejoProps, issueIndex } from '../common/props';

export const addDependencyAction = createAction({
  auth: forgejoAuth,
  name: 'add_dependency',
  classification: 'WRITE',
  displayName: 'Set Issue Dependency',
  description: 'Makes an issue depend on, or block, another issue of the same repository; a link that already exists stays.',
  audience: 'both',
  aiMetadata: {
    description:
      'Link two issues of one repository: the issue either depends on the other issue, so it cannot be closed while that one is open, or blocks it. An epic depends on each of its sub-issues. A link that already exists is kept and reported with created false, so repeating the call changes nothing more.',
    idempotent: true,
  },
  props: {
    owner: forgejoProps.owner(),
    repo: forgejoProps.repo(),
    number: forgejoProps.issueNumber(),
    relation: Property.StaticDropdown({
      displayName: 'Relation',
      description: 'How the issue relates to the other issue.',
      required: true,
      defaultValue: 'depends_on',
      options: {
        options: [
          { label: 'Depends on the other issue', value: 'depends_on' },
          { label: 'Blocks the other issue', value: 'blocks' },
        ],
      },
    }),
    other: Property.Number({
      displayName: 'Other Issue Number',
      description: 'The number of the other issue in the same repository.',
      required: true,
    }),
  },
  async run({ auth, propsValue }) {
    const issue = issueIndex(propsValue.number);
    const other = issueIndex(propsValue.other);
    const relation = propsValue.relation;
    if (relation !== 'depends_on' && relation !== 'blocks') {
      throw new Error('Relation must be "depends_on" or "blocks".');
    }
    return forgejoIssues.addDependency({
      auth: forgejoConnection.toProps(auth),
      repo: { owner: propsValue.owner, repo: propsValue.repo },
      dependent: relation === 'depends_on' ? issue : other,
      blocker: relation === 'depends_on' ? other : issue,
    });
  },
});

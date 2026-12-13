import {
  handleResolveLinkedIssues,
  handleResolveMetaIssues,
  handleResolveStaleIssues,
  handleResolveSubtasksOf
} from './jql.js';
import {
  handleIssueCommented,
  handleIssueCreated,
  handleIssueUpdated
} from './listeners.js';
import {
  adminResolver,
  issuePanelResolver,
  uimResolver
} from './resolvers.js';
import { handleCheckStaleIssues } from './scheduled.js';
import { handleTransitionPostFunction } from './workflows.js';

export const onIssueUpdated = (event, context) => handleIssueUpdated(event, context);
export const onIssueCreated = (event, context) => handleIssueCreated(event, context);
export const onIssueCommented = (event, context) => handleIssueCommented(event, context);
export const onTransitionPostFunction = (event, context) => handleTransitionPostFunction(event, context);
export const checkStaleIssues = (event, context) => handleCheckStaleIssues(event, context);

export const resolveStaleIssues = (args) => handleResolveStaleIssues(args);
export const resolveMetaIssues = (args) => handleResolveMetaIssues(args);
export const resolveLinkedIssues = (args) => handleResolveLinkedIssues(args);
export const resolveSubtasksOf = (args) => handleResolveSubtasksOf(args);

export { adminResolver, issuePanelResolver, uimResolver };

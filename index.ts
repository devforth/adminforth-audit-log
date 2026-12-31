import type { 
  AdminForthResource, 
  IAdminForth,
  AdminUser,
} from "adminforth";

import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js';

import { AdminForthPlugin, AllowedActionsEnum, AdminForthSortDirections, AdminForthDataTypes, HttpExtra, ActionCheckSource, Filters, afLogger, encodeRecordId, isCompositePrimaryKey, primaryKeyColumnNames,  } from "adminforth";
import { PluginOptions } from "./types.js";

dayjs.extend(utc);

type AdminUserWithExecutor = AdminUser & { executedBy?: string };

function executedByRecord(options: PluginOptions, user?: AdminUser): Record<string, string> {
  const columnName = options.resourceColumns.resourceExecutedByColumnName;
  const executedBy = (user as AdminUserWithExecutor | undefined)?.executedBy;
  return columnName && executedBy ? { [columnName]: executedBy } : {};
}

export default class AuditLogPlugin extends AdminForthPlugin {
 
  options: PluginOptions;
  auditLogResource!: string;

  constructor(options: PluginOptions) {
    super(options, import.meta.url);
    this.options = options;
    this.shouldHaveSingleInstancePerWholeApp = () => true;
  }


  instanceUniqueRepresentation(pluginOptions: any) : string {
    return `single`;
  }
 
  static defaultError = 'Sorry, you do not have access to this resource.'

  async getIpAndCountry(headers: Record<string, any>): Promise<{ country: string | null, clientIp: string | null }> {
    let clientIp: string | null = null;
    if (this.options.resourceColumns.resourceIpColumnName) {
      clientIp = this.adminforth.auth.getClientIp(headers);
    }
    let country: string | null = null;
    if (this.options.resourceColumns.resourceCountryColumnName && clientIp) {
      country = await this.getClientIpCountry(headers, clientIp);
    }
    return { country, clientIp };
  }

  async getClientIpCountry(headers: Record<string, any>, clientIp: string | null): Promise<string | null> {
    const headersLower = Object.keys(headers).reduce((acc: Record<string, any>, key: string) => {
      acc[key.toLowerCase()] = headers[key];
      return acc;
    }, {});

    if (this.options.isoCountryCodeRequestHeader) {
      const cfCountry = headersLower[this.options.isoCountryCodeRequestHeader.toLowerCase()];
      if (cfCountry && cfCountry !== 'XX') {
        return cfCountry.toUpperCase();
      }
    }

    //  DB CHECK
    const ipCol = this.options.resourceColumns.resourceIpColumnName!;
    const countryCol = this.options.resourceColumns.resourceCountryColumnName!;

    const existingLog = await this.adminforth.resource(this.auditLogResource).get(Filters.AND(Filters.EQ(ipCol, clientIp), Filters.IS_NOT_EMPTY(countryCol)));
    if (existingLog) {
      return existingLog[countryCol];
    }
    
    //  API Request
    try {
      const apiUrl = `https://ipinfo.io/${clientIp}/json`;
      
      const response = await fetch(apiUrl, { signal: AbortSignal.timeout(2000) });
      if (response.status !== 200) {
        return null;
      }   

      const data: any = await response.json();
      const country = data.country;

      if (country && typeof country === 'string' && country.length === 2) {
          return country.toUpperCase();
      }

    } catch (e) { 
      console.error('Error fetching IP country', e);
    }

    return null;
  }
  createLogRecord = async (resource: AdminForthResource, action: AllowedActionsEnum | string, data: Record<string, any>, user?: AdminUser, oldRecord?: Record<string, any>, extra?: HttpExtra) => {
    if (user?.isExternalUser) {
      // audit log does not support logging for external (non-adminforth) users.
      return { ok: true };
    }
    
    // record id is built from all primary key columns, so resources with composite primary key are supported
    const recordId = encodeRecordId(resource, { ...(oldRecord || {}), ...(data || {}) });
    const connector = this.adminforth.connectors[resource.dataSource];
    
    // log known columns only: app code may pass raw rows with undeclared fields to updateResourceRecord/deleteResourceRecord.
    // dataSourceColumns adds the password hash column core registers at login, so it is masked below like any backendOnly column
    const columns = [...resource.columns, ...resource.dataSourceColumns.filter((d) => !resource.columns.some((c) => c.name === d.name))];
    const declaredOnly = (record?: Record<string, any> | null) => {
      const result: Record<string, any> = {};
      for (const c of columns) {
        if (record && c.name in record) {
          result[c.name] = record[c.name];
        }
      }
      return result;
    };

    const newRecord = action == AllowedActionsEnum.delete ? {} : declaredOnly(await connector.getRecordByPrimaryKey(resource, recordId));
    if (action !== AllowedActionsEnum.delete) {
      oldRecord = JSON.parse(JSON.stringify(declaredOnly(oldRecord))) as Record<string, any>;
    } else {
      oldRecord = declaredOnly(data);
    }

    if (action !== AllowedActionsEnum.delete) {
        const columnsNamesList = columns.map((c) => c.name);
        columnsNamesList.forEach((key) => {
            if (JSON.stringify(oldRecord[key]) == JSON.stringify(newRecord[key])) {
                delete oldRecord[key];
                delete newRecord[key];
            }
        });
    }

    const checks = await Promise.all(
      columns.map(async (c) => {
        if (typeof c.backendOnly === "function") {
          if (!user) {
            // a write from code without a user: nobody to check, so the value stays hidden
            return { col: c, result: true };
          }
          const result = await c.backendOnly({
            adminUser: user,
            resource,
            // no pk on purpose: other admins read the log, so an owner-only rule must not unmask the writer's own record
            meta: {},
            source: ActionCheckSource.ShowRequest,
            adminforth: this.adminforth,
          });
          return { col: c, result };
        }
        return { col: c, result: c.backendOnly ?? false };
      })
    );

    const backendOnlyColumns = checks
      .filter(({ result }) => result === true)
      .map(({ col }) => col);
    
    backendOnlyColumns.forEach((c) => {
        if (JSON.stringify(oldRecord[c.name]) != JSON.stringify(newRecord[c.name])) {
            if (action !== AllowedActionsEnum.delete) {
                newRecord[c.name] = '<hidden value after>'
            }
            if (action !== AllowedActionsEnum.create) {
                oldRecord[c.name] = '<hidden value before>'
            }
        } else {
            delete oldRecord[c.name];
            delete newRecord[c.name];
        }
    });

    const { country, clientIp } = await this.getIpAndCountry(extra?.headers || {});

    const record = {
      [this.options.resourceColumns.resourceIdColumnName]: resource.resourceId,
      [this.options.resourceColumns.resourceActionColumnName]: action,
      [this.options.resourceColumns.resourceDataColumnName]: { 'oldRecord': oldRecord || {}, 'newRecord': newRecord },
      [this.options.resourceColumns.resourceUserIdColumnName]: user?.pk ?? null,
      [this.options.resourceColumns.resourceRecordIdColumnName]: recordId,
      // utc iso string
      [this.options.resourceColumns.resourceCreatedColumnName]: dayjs.utc().toISOString(),
      ...executedByRecord(this.options, user),
      ...(clientIp ? {[this.options.resourceColumns.resourceIpColumnName!]: clientIp} : {}),
      ...(country ? {[this.options.resourceColumns.resourceCountryColumnName!]: country } : {}),
    }
    // the change is already saved, so a refused entry (e.g. NOT NULL user column and no user) must not fail it
    const { error } = await this.adminforth.resource(this.auditLogResource).asSystem({ adminUser: user }).create(record)
      .catch((e) => ({ error: e }));
    if (error) {
      afLogger.error(`AuditLogPlugin: Error creating log record for resource ${resource.resourceId} action ${action} recordId ${recordId}: ${error}`);
    }
    return {ok: true};
  }

  /**
   * Create a custom action in the audit log resource
   * @param resourceId - The resourceId of the resource that the action is being performed on. Can be null if the action is not related to a specific resource.
   * @param recordId - The recordId of the record that the action is being performed on. Can be null if the action is not related to a specific record.
   * @param actionId - The id of the action being performed, can be random string
   * @param data - The data to be stored in the audit log
   * @param user - The adminUser user performing the action. Skip it for actions of your own code, e.g. a cron job
   */
  logCustomAction = async (params: {
      resourceId: string | null, 
      recordId: string | null,
      actionId: string,
      oldData: Object | null,
      data: Object,
      user?: AdminUser,
      headers?: Record<string, string>
  }) => {
      const { resourceId, recordId, actionId, oldData, data, user, headers } = params;

      if (user?.isExternalUser) {
        return { ok: true };
      }

      // if type of params is not object, throw error
      if (typeof params !== 'object') {
        throw new Error('params must be an object, please check AdminFoirth AuditLog custom action documentation')
      }
    
    if (resourceId) {
      const resource = this.adminforth.config.resources.find((r) => r.resourceId === resourceId);
      if (!resource) {
        const similarResource = this.adminforth.config.resources.find((r) => r.resourceId.includes(resourceId));
        throw new Error(`Resource ${resourceId} not found. Did you mean ${similarResource?.resourceId}?`)
      }
      if (this.options.excludeResourceIds?.includes(resourceId)) return { ok: true };
    }

    const { country, clientIp } = await this.getIpAndCountry(headers || {});

    const record = {
      [this.options.resourceColumns.resourceIdColumnName]: resourceId,
      [this.options.resourceColumns.resourceActionColumnName]: actionId,
      [this.options.resourceColumns.resourceDataColumnName]: { 'oldRecord': oldData || {}, 'newRecord': data },
      [this.options.resourceColumns.resourceUserIdColumnName]: user?.pk ?? null,
      [this.options.resourceColumns.resourceRecordIdColumnName]: recordId,
      [this.options.resourceColumns.resourceCreatedColumnName]: dayjs.utc().toISOString(),
      ...executedByRecord(this.options, user),
      ...(clientIp ? {[this.options.resourceColumns.resourceIpColumnName!]: clientIp} : {}),
      ...(country ? {[this.options.resourceColumns.resourceCountryColumnName!]: country } : {}),
    }

    const { error } = await this.adminforth.resource(this.auditLogResource).asSystem({ adminUser: user }).create(record);
    if (error) {
      afLogger.error(`AuditLogPlugin: Error creating log record custom recordId ${recordId}: ${error}`);
    }
  }


  modifyResourceConfig(adminforth: IAdminForth, resourceConfig: AdminForthResource) {
    super.modifyResourceConfig(adminforth, resourceConfig);
    this.adminforth = adminforth;
    const columnToModify = resourceConfig.columns.find((c) => c.name === this.options.resourceColumns.resourceIdColumnName);
    if (!columnToModify) {
      throw new Error(`Column ${this.options.resourceColumns.resourceIdColumnName} not found in ${resourceConfig.label}`)
    }
    this.auditLogResource = resourceConfig.resourceId;
    const existingResources: { value: string, label: string }[] = [];
    this.adminforth.config.resources.forEach((resource) => {

      if (this.options.excludeResourceIds?.includes(resource.resourceId)) {
        return;
      }
      // two logs which record each other never stop
      if (resource !== resourceConfig && resource.plugins?.some((p) => p instanceof AuditLogPlugin && !p.options.excludeResourceIds?.includes(resourceConfig.resourceId))) {
        return;
      }
      
      existingResources.push({value: resource.resourceId, label: resource.label});
      
      resource.options = resource.options || {} as any;
      if (!resource.options.actions) {
        resource.options.actions = [];
      }
      if (resource.resourceId !== this.auditLogResource) {
      const historyActionId = 'audit_log_history_btn';
      if (!resource.options.actions.find((a) => a.id === historyActionId)) {
        resource.options.actions.push({
          id: historyActionId,
          name: 'Edit History',
          showIn: {
            list: false,
            showButton: false, 
            showThreeDotsMenu: true 
          },
          action: async () => ({ ok: true }),
          customComponent: {
            file: this.componentPath('RelatedLogsLink.vue'),
            meta: {
              pluginInstanceId: this.pluginInstanceId,
              auditLogResourceId: this.auditLogResource,
              resourceColumns: this.options.resourceColumns,
              pkName: resource.columns.find((c) => c.primaryKey)?.name || 'id',
              // all primary key columns, so component can build record id of composite primary key resource
              pkNames: primaryKeyColumnNames(resource),
              title: 'Edit History'
            }
          }
        });
      }
    }

      if (this.auditLogResource === resource.resourceId) {
        const executedByColumnName = this.options.resourceColumns.resourceExecutedByColumnName;
        if (executedByColumnName && !resource.columns.some((column) => column.name === executedByColumnName)) {
          throw new Error(`Column ${executedByColumnName} not found in ${resource.label}`);
        }
        let diffColumn = resource.columns.find((c) => c.name === this.options.resourceColumns.resourceDataColumnName); 
        if (!diffColumn) {
          throw new Error(`Column ${this.options.resourceColumns.resourceDataColumnName} not found in ${resource.label}`)
        }
        if (diffColumn.type !== AdminForthDataTypes.JSON) {
          throw new Error(`Column ${this.options.resourceColumns.resourceDataColumnName} must be of type 'json'`)
        }
     
        diffColumn.showIn = {
          show: true,
          list: false,
          edit: false,
          create: false,
          filter: false,
        };
        diffColumn.components = {
          show: { 
            file: this.componentPath('AuditLogView.vue'),
            meta: {
              ...this.options, 
              pluginInstanceId: this.pluginInstanceId
            }
          }
        }
        resource.options.defaultSort = {
            columnName: this.options.resourceColumns.resourceCreatedColumnName,
            direction: AdminForthSortDirections.desc
        }
        return;
      };

      const hooks = resource.hooks!;
      hooks.edit!.afterSave!.push(async ({ resource, updates, adminUser, oldRecord, extra }) => {
        return await this.createLogRecord(resource, 'edit' as AllowedActionsEnum, updates, adminUser, oldRecord, extra)
      });

      hooks.delete!.afterSave!.push(async ({ resource, record, adminUser, extra }) => {
        return await this.createLogRecord(resource, 'delete' as AllowedActionsEnum, record, adminUser, record, extra)
      });

      hooks.create!.afterSave!.push(async ({ resource, record, adminUser, extra }) => {
        return await this.createLogRecord(resource, 'create' as AllowedActionsEnum, record, adminUser, undefined, extra)
      });

      if (resource.resourceId !== this.auditLogResource) {
        resource.options.pageInjections = resource.options.pageInjections || {};
        resource.options.pageInjections.list = resource.options.pageInjections.list || {};
        
        if (!resource.options.pageInjections.list.threeDotsDropdownItems) {
          resource.options.pageInjections.list.threeDotsDropdownItems = [];
        }

        (resource.options.pageInjections.list.threeDotsDropdownItems as any[]).push({
          file: this.componentPath('RelatedLogsLink.vue'),
          meta: {
            auditLogResourceId: this.auditLogResource,
            resourceColumns: this.options.resourceColumns,
            pkName: resource.columns.find((c) => c.primaryKey)?.name || 'id',
            // all primary key columns, so component can build record id of composite primary key resource
            pkNames: primaryKeyColumnNames(resource),
            title: 'Edit History'
          }
        });
      }

    })
    columnToModify.enum = existingResources;

    // make resource id clickable in show view, so user can navigate to the list of that resource
    columnToModify.components = columnToModify.components || {};
    if (!columnToModify.components.show) {
      columnToModify.components.show = {
        file: this.componentPath('ResourceIdLink.vue'),
        meta: {
          pluginInstanceId: this.pluginInstanceId,
        }
      };
    }

    const recordIdColumn = resourceConfig.columns.find((c) => c.name === this.options.resourceColumns.resourceRecordIdColumnName);
    if (!recordIdColumn) {
      throw new Error(`Column ${this.options.resourceColumns.resourceRecordIdColumnName} not found in ${resourceConfig.label}`)
    }
    if (!recordIdColumn.foreignResource) {
      for (const resource of existingResources) {
        // core does not support foreignResource pointing to resource with composite primary key yet,
        // so such resources are still logged, but their record id is not clickable
        const targetResource = this.adminforth.config.resources.find((r) => r.resourceId === resource.value);
        if (targetResource && isCompositePrimaryKey(targetResource)) {
          continue;
        }
        if(!recordIdColumn.foreignResource?.polymorphicResources) {
          recordIdColumn.foreignResource = {
            polymorphicResources: [],
            polymorphicOn: this.options.resourceColumns.resourceIdColumnName 
          };
        }
        recordIdColumn.foreignResource.polymorphicResources!.push({
          resourceId: resource.value,
          whenValue: resource.value
        });
      }
    } else {
      afLogger.warn(`AuditLogPlugin: Record Id column already has foreignResource. We recomend to remove it, so we can setup it to connect audit log resource with logged resource.`);
    }
  }
}

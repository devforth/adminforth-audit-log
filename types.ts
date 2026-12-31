import  {type PluginsCommonOptions } from "adminforth";

export interface PluginOptions extends PluginsCommonOptions {
    /**
     * Id of the resource to be ignored from audit log.
    */
    excludeResourceIds?: string[];
    /**
     * Mappping of columns for audit log table.
    */
    resourceColumns: {
        /** 
         * Should be name of column were plugin will store resourceId.
         * Column should be of type string.
        */
        resourceIdColumnName: string

        /** 
         * Should be name of column were plugin will store action.
         * Column should be of type string.
        */
        resourceActionColumnName: string

        /** 
         * Should be name of column were plugin will store data.
         * Column should be of type JSON.
        */
        resourceDataColumnName: string

        /** 
         * Should be name of column were plugin will store user id.
         * Column should be same type as type of column where user id is stored.
         * E.g. is user id is stored as UUID, then this column should be of type UUID.
         * Should be nullable: changes made by your own code without a user are logged without a user id.
        */
        resourceUserIdColumnName: string

        resourceRecordIdColumnName: string

        resourceCreatedColumnName: string

        /**
         * Optional column for the software actor executing an action on behalf of the user.
         */
        resourceExecutedByColumnName?: string

        resourceCountryColumnName?: string
        
        resourceIpColumnName?: string
    }
 

    /*
    * should be in format ISO 3166-1 alpha-2
    * e.g. for ckloudflare it should be 'CF-IPCountry'
    */
    isoCountryCodeRequestHeader?: string;
}

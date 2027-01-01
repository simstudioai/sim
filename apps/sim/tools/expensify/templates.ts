/**
 * Default FreeMarker templates for Expensify's export jobs, used when the caller gives none.
 * Values are read with a default (`!""`) so a field an expense lacks prints blank instead of
 * failing the job, and text is quoted (CSV) or escaped (`?json_string`) so a merchant name with a
 * comma or quote cannot break the output. The variables are the documented template fields:
 * https://integrations.expensify.com/Integration-Server/doc/export_report_template.html
 * Template literals escape FreeMarker's `${` as `\${`.
 */

/**
 * CSV of every expense on the exported reports, with a header row. Merchant, amount, and date are
 * the values the website shows: the user's edits when there are any, and the amount converted to
 * the report currency, with that currency, when the expense was in another one.
 */
export const EXPENSIFY_REPORT_CSV_TEMPLATE = `<#function q value>
    <#if value?is_number>
        <#local text = value?c>
    <#elseif value?is_boolean>
        <#local text = value?string("true", "false")>
    <#else>
        <#local text = "\${value}">
    </#if>
    <#return "\\"" + text?replace("\\"", "\\"\\"") + "\\"">
</#function>
<#if addHeader == true>
    Report ID,Report Name,Report Status,Submitter,Policy,Expense ID,Date,Merchant,Amount,Currency,Category,Tag,Comment,Reimbursable,Billable<#lt>
</#if>
<#list reports as report>
    <#list report.transactionList as expense>
        <#if expense.modifiedMerchant?has_content>
            <#assign merchant = expense.modifiedMerchant>
        <#else>
            <#assign merchant = expense.merchant!"">
        </#if>
        <#assign currency = expense.currency!"">
        <#if expense.convertedAmount?has_content>
            <#assign amount = expense.convertedAmount/100>
            <#assign currency = report.currency!currency>
        <#elseif expense.modifiedAmount?has_content>
            <#assign amount = expense.modifiedAmount/100>
        <#else>
            <#assign amount = (expense.amount!0)/100>
        </#if>
        <#if expense.modifiedCreated?has_content>
            <#assign created = expense.modifiedCreated>
        <#else>
            <#assign created = expense.created!"">
        </#if>
        \${q(report.reportID!"")},<#t>
        \${q(report.reportName!"")},<#t>
        \${q(report.status!"")},<#t>
        \${q(report.accountEmail!"")},<#t>
        \${q(report.policyName!"")},<#t>
        \${q(expense.transactionID!"")},<#t>
        \${q(created)},<#t>
        \${q(merchant)},<#t>
        \${amount?string("0.00")},<#t>
        \${q(currency)},<#t>
        \${q(expense.category!"")},<#t>
        \${q(expense.tag!"")},<#t>
        \${q(expense.comment!"")},<#t>
        \${(expense.reimbursable!false)?string("true", "false")},<#t>
        \${(expense.billable!false)?string("true", "false")}<#lt>
    </#list>
</#list>`

/** A JSON array with one object per expense on the exported reports, with the CSV's values. */
export const EXPENSIFY_REPORT_JSON_TEMPLATE = `<#function s value>
    <#if value?is_number>
        <#return "\\"" + value?c + "\\"">
    <#elseif value?is_boolean>
        <#return value?string("true", "false")>
    </#if>
    <#return "\\"" + "\${value}"?json_string + "\\"">
</#function>
[<#lt>
<#assign first = true>
<#list reports as report>
    <#list report.transactionList as expense>
        <#if expense.modifiedMerchant?has_content>
            <#assign merchant = expense.modifiedMerchant>
        <#else>
            <#assign merchant = expense.merchant!"">
        </#if>
        <#assign currency = expense.currency!"">
        <#if expense.convertedAmount?has_content>
            <#assign amount = expense.convertedAmount/100>
            <#assign currency = report.currency!currency>
        <#elseif expense.modifiedAmount?has_content>
            <#assign amount = expense.modifiedAmount/100>
        <#else>
            <#assign amount = (expense.amount!0)/100>
        </#if>
        <#if expense.modifiedCreated?has_content>
            <#assign created = expense.modifiedCreated>
        <#else>
            <#assign created = expense.created!"">
        </#if>
        <#if !first>,</#if><#assign first = false><#t>
        {<#t>
        "reportID": \${s(report.reportID!"")},<#t>
        "reportName": \${s(report.reportName!"")},<#t>
        "reportStatus": \${s(report.status!"")},<#t>
        "submitter": \${s(report.accountEmail!"")},<#t>
        "policyName": \${s(report.policyName!"")},<#t>
        "transactionID": \${s(expense.transactionID!"")},<#t>
        "date": \${s(created)},<#t>
        "merchant": \${s(merchant)},<#t>
        "amount": \${amount?c},<#t>
        "currency": \${s(currency)},<#t>
        "category": \${s(expense.category!"")},<#t>
        "tag": \${s(expense.tag!"")},<#t>
        "comment": \${s(expense.comment!"")},<#t>
        "reimbursable": \${(expense.reimbursable!false)?string("true", "false")},<#t>
        "billable": \${(expense.billable!false)?string("true", "false")}<#t>
        }<#lt>
    </#list>
</#list>
]`

/**
 * Expensify's own default reconciliation template, verbatim from the reconciliation template
 * reference: https://integrations.expensify.com/Integration-Server/doc/#templates-for-reconciliation
 */
export const EXPENSIFY_RECONCILIATION_CSV_TEMPLATE = `<#-- Functions -->
<#function quoteCsv string>
    <#if isCsv && string?contains(",") && !string?starts_with("\\"")>
        <#return "\\"" + string?replace("\\"", "\\\\\\"") + "\\"">
    </#if>
    <#return string>
</#function>
<#function unescapeHtml string>
    <#return string?replace("&lt;", "<")?replace("&gt;", ">")?replace("&amp;", "&")?replace("&quot;", "\\"")?replace("&apos;", "'")>
</#function>
<#-- Header Line -->
<#if addHeader>
    Original Merchant,<#t>
    Modified Merchant,<#t>
    Posted date,<#t>
    Sales date,<#t>
    Modified Sales date,<#t>
    Original Amount,<#t>
    Modified Amount,<#t>
    Currency,<#t>
    Split,<#t>
    Category,<#t>
    Tag,<#t>
    Email,<#t>
    Card name,<#t>
    Expense status,<#t>
    Report name,<#t>
    Report status,<#t>
    Submitted to,<#t>
    Report URL,<#t>
    Comment,<#t>
    External ID,<#t>
    Report ID<#lt>
</#if>
<#list cards as card, reports>
    <#list reports as report>
        <#list report.transactionList as transaction>
            <#-- Assign an expense status based off of the report ID -->
            <#if transaction.reportID lt 0>
                <#assign status = "deleted">
            <#elseif transaction.reportID gt 0>
                <#assign status = "reported">
            <#else>
                <#assign status = "unreported">
            </#if>
            <#-- Do not print the modified created if it is the same as the original -->
            <#if transaction.originalCreated == transaction.modifiedCreated>
                <#assign modifiedCreated = "">
            <#else>
                <#assign modifiedCreated = transaction.modifiedCreated>
            </#if>
            <#-- Only print the reportID if it greater than 0 -->
            <#if report.ID gt 0>
                <#assign reportID = report.ID?c>
            <#else>
                <#assign reportID = "">
            </#if>
            <#-- Original Merchant -->\${quoteCsv(unescapeHtml(transaction.originalMerchant))},<#t>
            <#-- Modified Merchant -->\${quoteCsv(unescapeHtml(transaction.modifiedMerchant))},<#t>
            <#-- Posted date -->\${transaction.posted},<#t>
            <#-- Sales date -->\${transaction.originalCreated},<#t>
            <#-- Modified Sales -->\${modifiedCreated},<#t>
            <#-- Original Amount -->\${(-transaction.originalAmount/100)?string("0.##")},<#t>
            <#-- Modified Amount -->\${transaction.amountModified?then((-transaction.modifiedAmount/100)?string("0.##"), "")},<#t>
            <#-- Currency -->\${transaction.currency},<#t>
            <#-- Split -->\${transaction.split?then("YES","NO")},<#t>
            <#-- Category -->\${quoteCsv(unescapeHtml(transaction.category))},<#t>
            <#-- Tag -->\${quoteCsv(unescapeHtml(transaction.tag))},<#t>
            <#-- Email -->\${card.owner},<#t>
            <#-- Card name -->\${quoteCsv(unescapeHtml(card.name))},<#t>
            <#-- Expense status -->\${status},<#t>
            <#-- Report name -->\${quoteCsv(unescapeHtml(report.name))},<#t>
            <#-- Report status -->\${report.status.displayName!""},<#t>
            <#-- Submitted to -->\${report.managerEmail},<#t>
            <#-- Report URL -->\${report.url},<#t>
            <#-- Comment -->\${quoteCsv(unescapeHtml(transaction.comment))},<#t>
            <#-- External ID -->\${quoteCsv(unescapeHtml(transaction.externalID))},<#t>
            <#-- Report ID -->\${reportID}<#lt>
        </#list>
    </#list>
</#list>`

/**
 * The fields of Expensify's JSON reconciliation sample, with text escaped so a merchant name
 * cannot break the output.
 */
export const EXPENSIFY_RECONCILIATION_JSON_TEMPLATE = `[<#lt>
<#assign first = true>
<#list cards as card, reports>
    <#list reports as report>
        <#list report.transactionList as expense>
            <#if !first>,</#if><#assign first = false><#t>
            {<#t>
            "Original Merchant": "\${(expense.originalMerchant!"")?json_string}",<#t>
            "Posted date": "\${(expense.posted!"")?json_string}",<#t>
            "Sales date": "\${(expense.originalCreated!"")?json_string}",<#t>
            "Modified Sales date": "\${(expense.modifiedCreated!"")?json_string}",<#t>
            "Original Amount": \${(-expense.originalAmount/100)?string("0.00")},<#t>
            "Currency": "\${(expense.currency!"")?json_string}",<#t>
            "Card owner": "\${(card.owner!"")?json_string}",<#t>
            "Report ID": "\${(report.base62ID!"")?json_string}"<#t>
            }<#lt>
        </#list>
    </#list>
</#list>
]`

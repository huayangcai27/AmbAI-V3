export const docLabels={readme:"README · 项目说明",table:"Excel 地址表",drawing:"原理图",manual:"产品说明书"}
export type DocKind=keyof typeof docLabels
export type ProjectDoc={file:string;name:string;kind:DocKind;current:boolean;note:string;revision?:string}
export type DocOp={action:"list"}|{action:"pdf";file:string}|{action:"preview";file:string;sheet?:string}|{action:"select";file:string;digest:string;revision:string}|{action:"upload";kind:DocKind}|{action:"create";body:string}
export type DocResult={items:ProjectDoc[];preview?:{text:string;warning?:string;sheets?:string[];digest:string};selected?:string;notice?:string}

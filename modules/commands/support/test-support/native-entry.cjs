const {runCommander}=require('@laoban/cli-commander');
const {ErrorsException}=require('@laoban/errors');
module.exports=function main({registerCommands,nativeCommandServices}){
    const output={writeOut:text=>process.stdout.write(text),writeErr:text=>process.stderr.write(text)};
    runCommander({name:'laoban',description:'Command integration fixture'},(cli,root)=>
        registerCommands(cli,root,nativeCommandServices(output.writeOut,output.writeErr,bytes=>new Promise((resolve,reject)=>process.stdout.write(bytes,e=>e?reject(e):resolve())))),
        process.argv.slice(2),output).then(code=>{process.exitCode=code;}).catch(error=>{
        if(error instanceof ErrorsException)for(const problem of error.errors)output.writeErr('Error: '+problem+'\n');
        else output.writeErr((error instanceof Error?error.message:String(error))+'\n');
        process.exitCode=1;
    });
};
